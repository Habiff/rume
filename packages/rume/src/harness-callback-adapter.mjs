// In-process event-wake adapter for a harness running in the same Node process.
//
// This module does NOT open a listener, call a URL, spawn a process, read a
// credential, or execute task payloads. The harness host explicitly opts in and
// supplies an authenticated local callback function plus the capabilities that
// callback may receive. Rume remains the authority for identity, capability,
// delivery, acknowledgement, retry and receipts.
import { createHash } from 'node:crypto'

export const CALLBACK_EVENT_VERSION = 1
export const DEFAULT_CALLBACK_MAX_ATTEMPTS = 4
export const MAX_CALLBACK_ATTEMPTS = 8
export const DEFAULT_CALLBACK_RETRY_MS = 250
export const MAX_CALLBACK_RETRY_MS = 60_000
const CAPABILITY_RE = /^[a-z][a-z0-9_.:-]*$/i
const ACK_STATES = new Set(['acknowledged', 'running', 'completed'])
const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled', 'expired', 'superseded'])

export const CALLBACK_BOUNDARY_PROOF = Object.freeze({
  version: CALLBACK_EVENT_VERSION,
  transport: 'in-process',
  optIn: true,
  listener: false,
  outboundNetwork: false,
  providerCalls: false,
  credentialAccess: false,
  authentication: 'harness-connector-session',
  acknowledgement: 'durable-harness-ack',
  idempotencyKey: 'deliveryId',
  retry: 'bounded-exponential-backoff',
})

function adapterError(message, code = 'callback-invalid', status = 400) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

function clone(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value))
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(number)))
}

function normalizeCapabilities(value) {
  if (!Array.isArray(value) || value.length > 20) {
    throw adapterError('capabilities must be an array of at most 20 strings.')
  }
  const seen = new Set()
  const out = []
  for (const raw of value) {
    if (typeof raw !== 'string') throw adapterError('capabilities entries must be strings.')
    const capability = raw.trim()
    if (!capability || capability.length > 80 || !CAPABILITY_RE.test(capability)) {
      throw adapterError('Invalid callback capability.')
    }
    if (seen.has(capability)) continue
    seen.add(capability)
    out.push(capability)
  }
  if (!out.length) throw adapterError('At least one callback capability is required.')
  return out.sort()
}

function receiptDigest(receipt) {
  return createHash('sha256').update(JSON.stringify(receipt)).digest('hex')
}

export function publicCallbackReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return null
  const safe = {
    version: CALLBACK_EVENT_VERSION,
    deliveryId: receipt.deliveryId,
    eventId: receipt.eventId,
    taskId: receipt.taskId,
    connectorId: receipt.connectorId,
    agent: receipt.agent,
    attemptId: receipt.attemptId,
    correlationId: receipt.correlationId,
    idempotencyKey: receipt.idempotencyKey || receipt.deliveryId,
    capabilityScope: Array.isArray(receipt.capabilityScope) ? [...receipt.capabilityScope] : [],
    accepted: receipt.accepted === true,
    acknowledged: receipt.acknowledged === true,
    duplicate: receipt.duplicate === true,
    state: receipt.state,
    attempt: Number.isFinite(Number(receipt.attempt)) ? Number(receipt.attempt) : 0,
    maxAttempts: Number.isFinite(Number(receipt.maxAttempts)) ? Number(receipt.maxAttempts) : 0,
    nextAttemptAt: receipt.nextAttemptAt || null,
    reason: receipt.reason || null,
    createdAt: receipt.createdAt,
  }
  return Object.freeze({ ...safe, sha256: receiptDigest(safe) })
}

function createReceipt(fields) {
  return publicCallbackReceipt(fields)
}

export function createCallbackAdapter({
  connectorId,
  agent,
  sessionId,
  capabilities,
  onEvent,
  now = () => Date.now(),
  sleepImpl = ms => new Promise(resolve => setTimeout(resolve, ms)),
  maxAttempts = DEFAULT_CALLBACK_MAX_ATTEMPTS,
  retryBaseMs = DEFAULT_CALLBACK_RETRY_MS,
  maxRetryMs = MAX_CALLBACK_RETRY_MS,
  deliveryLookup,
  receipts = [],
} = {}) {
  if (typeof connectorId !== 'string' || !connectorId.trim()) {
    throw adapterError('connectorId is required.')
  }
  if (typeof agent !== 'string' || !agent.trim()) throw adapterError('agent is required.')
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    throw adapterError('sessionId is required.', 'session-required', 403)
  }
  if (typeof onEvent !== 'function') throw adapterError('onEvent callback is required.')
  if (typeof sleepImpl !== 'function') throw adapterError('sleepImpl must be a function.')
  if (deliveryLookup !== undefined && typeof deliveryLookup !== 'function') {
    throw adapterError('deliveryLookup must be a function.')
  }
  const id = connectorId.trim()
  const recipient = agent.trim().toLowerCase()
  const supported = normalizeCapabilities(capabilities)
  const attempts = clampInt(maxAttempts, 1, MAX_CALLBACK_ATTEMPTS, DEFAULT_CALLBACK_MAX_ATTEMPTS)
  const baseDelay = clampInt(retryBaseMs, 1, MAX_CALLBACK_RETRY_MS, DEFAULT_CALLBACK_RETRY_MS)
  const ceiling = clampInt(maxRetryMs, baseDelay, MAX_CALLBACK_RETRY_MS, MAX_CALLBACK_RETRY_MS)
  const seenReceipts = new Map()
  const inFlight = new Map()
  for (const raw of Array.isArray(receipts) ? receipts : []) {
    const receipt = publicCallbackReceipt(raw)
    if (receipt) seenReceipts.set(receipt.deliveryId, receipt)
  }

  function delayFor(attempt) {
    return Math.min(ceiling, baseDelay * 2 ** Math.max(0, attempt - 1))
  }

  function supports(scope) {
    const required = Array.isArray(scope) ? scope : []
    return required.length > 0 && required.every(item => supported.includes(item))
  }

  function storedDelivery(deliveryId) {
    if (typeof deliveryLookup === 'function') return deliveryLookup(deliveryId) || null
    return null
  }

  function validateDelivery(delivery) {
    if (!delivery || typeof delivery !== 'object' || Array.isArray(delivery)) {
      throw adapterError('Delivery not found.', 'delivery-not-found', 404)
    }
    const deliveryId = String(delivery.deliveryId || delivery.id || '')
    if (!deliveryId) throw adapterError('Delivery id is required.', 'delivery-invalid', 409)
    const deliveryConnector = String(delivery.connectorId || delivery.connector?.id || '')
    if (deliveryConnector !== id) {
      throw adapterError('Delivery belongs to another connector.', 'connector-mismatch', 403)
    }
    const deliveryAgent = String(delivery.agent || delivery.recipient || '').trim().toLowerCase()
    if (deliveryAgent !== recipient) {
      throw adapterError('Delivery belongs to another recipient.', 'recipient-mismatch', 403)
    }
    const eventId = String(delivery.eventId || delivery.event?.id || '')
    if (!eventId) throw adapterError('Delivery event id is required.', 'delivery-invalid', 409)
    const taskId = String(delivery.taskId || delivery.task?.id || '')
    if (!taskId) throw adapterError('Delivery task id is required.', 'delivery-invalid', 409)
    const attemptId = String(delivery.attemptId || delivery.event?.attemptId || '')
    if (!attemptId) throw adapterError('Delivery attempt id is required.', 'delivery-invalid', 409)
    const correlationId = String(delivery.correlationId || delivery.event?.correlationId || '')
    if (!correlationId) throw adapterError('Delivery correlation id is required.', 'delivery-invalid', 409)
    if (typeof deliveryLookup === 'function') {
      const stored = storedDelivery(deliveryId)
      if (!stored) throw adapterError('Delivery not found.', 'delivery-not-found', 404)
      if (String(stored.connectorId || '') !== id ||
          String(stored.agent || stored.recipient || '').trim().toLowerCase() !== recipient ||
          String(stored.eventId || '') !== eventId || String(stored.taskId || '') !== taskId) {
        throw adapterError('Delivery identity does not match durable storage.', 'delivery-invalid', 409)
      }
      if (stored.attemptId !== undefined && String(stored.attemptId) !== attemptId) {
        throw adapterError('Stale callback attempt.', 'attempt-mismatch', 409)
      }
      if (stored.correlationId !== undefined && String(stored.correlationId) !== correlationId) {
        throw adapterError('Correlation id does not match.', 'correlation-mismatch', 409)
      }
    }
    const scope = Array.isArray(delivery.capabilityScope)
      ? delivery.capabilityScope
      : Array.isArray(delivery.event?.capabilityScope)
        ? delivery.event.capabilityScope
        : []
    if (!supports(scope)) {
      throw adapterError('Unsupported callback capability.', 'capability-forbidden', 403)
    }
    return { deliveryId, eventId, taskId, attemptId, correlationId, idempotencyKey: deliveryId, capabilityScope: [...scope] }
  }

  function acknowledge(delivery) {
    const identity = validateDelivery(delivery)
    const state = String(delivery.state || 'queued')
    if (TERMINAL_STATES.has(state)) {
      throw adapterError('Delivery is terminal and cannot be acknowledged.', 'invalid-task-transition', 409)
    }
    if (delivery.attemptId && identity.attemptId !== String(delivery.attemptId)) {
      throw adapterError('Stale callback attempt.', 'attempt-mismatch', 409)
    }
    return identity
  }

  function receiptFor(identity, fields) {
    const receipt = createReceipt({
      ...identity,
      connectorId: id,
      agent: recipient,
      accepted: fields.accepted,
      acknowledged: fields.acknowledged,
      duplicate: fields.duplicate,
      state: fields.state,
      attempt: fields.attempt,
      maxAttempts: attempts,
      nextAttemptAt: fields.nextAttemptAt || null,
      reason: fields.reason || null,
      createdAt: new Date(now()).toISOString(),
    })
    seenReceipts.set(identity.deliveryId, receipt)
    return receipt
  }

  async function wake(delivery, { ack } = {}) {
    const identity = validateDelivery(delivery)
    if (typeof ack !== 'function') {
      throw adapterError('ack function is required for durable acknowledgement.')
    }
    const pending = inFlight.get(identity.deliveryId)
    if (pending) return pending
    const task = performWake(identity, delivery, ack)
    inFlight.set(identity.deliveryId, task)
    try {
      return await task
    } finally {
      if (inFlight.get(identity.deliveryId) === task) inFlight.delete(identity.deliveryId)
    }
  }

  async function performWake(identity, delivery, ack) {
    // Yield once before invoking any caller code so the in-flight entry is
    // installed first. A synchronous callback cannot re-enter and duplicate
    // delivery execution through a microtask race.
    await Promise.resolve()
    const existing = seenReceipts.get(identity.deliveryId)
    if (existing?.acknowledged) {
      return publicCallbackReceipt({
        ...existing,
        duplicate: true,
        reason: existing.reason || 'already-acknowledged',
        createdAt: new Date(now()).toISOString(),
      })
    }
    if (existing && existing.accepted !== true) {
      // Caller code was already entered. Its result did not prove acceptance,
      // so a retry must never invoke it again. This includes an explicit
      // rejection and an outcome left unknown by a throw or process loss.
      return publicCallbackReceipt({
        ...existing,
        duplicate: true,
        reason: existing.reason || 'callback-already-entered',
        createdAt: new Date(now()).toISOString(),
      })
    }
    const durableState = String(delivery.state || 'queued')
    if (TERMINAL_STATES.has(durableState)) {
      throw adapterError('Delivery is terminal.', 'invalid-task-transition', 409)
    }
    if (ACK_STATES.has(durableState)) {
      return receiptFor(identity, {
        accepted: true,
        acknowledged: true,
        duplicate: true,
        state: durableState,
        attempt: existing?.attempt || 0,
        reason: 'already-acknowledged',
      })
    }

    let lastReceipt = existing?.accepted ? existing : null
    let callbackAccepted = existing?.accepted === true
    if (!callbackAccepted) {
      // Callback code is at-most-once. It may have caused a side effect before
      // throwing, so retrying it can duplicate delivery even when no receipt
      // survived. Only the ACK path is safe to retry.
      const attempt = 1
      let callbackResult
      try {
        callbackResult = await onEvent({
          version: CALLBACK_EVENT_VERSION,
          deliveryId: identity.deliveryId,
          eventId: identity.eventId,
          taskId: identity.taskId,
          connectorId: id,
          agent: recipient,
          attemptId: identity.attemptId,
          correlationId: identity.correlationId,
          idempotencyKey: identity.deliveryId,
          capabilityScope: [...identity.capabilityScope],
          payload: clone(delivery.payload),
          expiresAt: delivery.expiresAt || null,
          attempt,
          maxAttempts: 1,
        })
      } catch (error) {
        lastReceipt = receiptFor(identity, {
          accepted: false,
          acknowledged: false,
          duplicate: false,
          state: 'callback-outcome-unknown',
          attempt,
          reason: error?.code || 'callback-failed',
          nextAttemptAt: null,
        })
        return publicCallbackReceipt(lastReceipt)
      }
      if (callbackResult === false || callbackResult?.accepted === false) {
        lastReceipt = receiptFor(identity, {
          accepted: false,
          acknowledged: false,
          duplicate: false,
          state: 'rejected',
          attempt,
          reason: callbackResult?.reason || 'callback-rejected',
        })
        return publicCallbackReceipt(lastReceipt)
      }
      callbackAccepted = true
      lastReceipt = receiptFor(identity, {
        accepted: true,
        acknowledged: false,
        duplicate: false,
        state: 'accepted',
        attempt,
      })
    }

    const callbackAttempt = lastReceipt?.attempt || 1
    for (let ackAttempt = 1; ackAttempt <= attempts; ackAttempt += 1) {
      let acknowledgment
      try {
        acknowledgment = await ack({
          deliveryId: identity.deliveryId,
          eventId: identity.eventId,
          taskId: identity.taskId,
          attemptId: identity.attemptId,
          correlationId: identity.correlationId,
          idempotencyKey: identity.deliveryId,
        })
      } catch (error) {
        const retrying = ackAttempt < attempts
        lastReceipt = receiptFor(identity, {
          accepted: true,
          acknowledged: false,
          duplicate: false,
          state: retrying ? 'ack-retrying' : 'ack-unconfirmed',
          attempt: callbackAttempt,
          reason: error?.code || 'ack-failed',
          nextAttemptAt: retrying
            ? new Date(now() + delayFor(ackAttempt)).toISOString()
            : null,
        })
        if (retrying) {
          await sleepImpl(delayFor(ackAttempt))
          continue
        }
        return publicCallbackReceipt(lastReceipt)
      }
      const acknowledged = ACK_STATES.has(acknowledgment?.state) ||
        acknowledgment?.acknowledged === true || acknowledgment?.ok === true
      const duplicate = acknowledgment?.duplicate === true || acknowledgment?.changed === false
      lastReceipt = receiptFor(identity, {
        accepted: true,
        acknowledged,
        duplicate,
        state: acknowledgment?.state || (acknowledged ? 'acknowledged' : 'unknown'),
        attempt: callbackAttempt,
        reason: acknowledged ? null : 'ack-not-confirmed',
        nextAttemptAt: acknowledged || ackAttempt >= attempts
          ? null
          : new Date(now() + delayFor(ackAttempt)).toISOString(),
      })
      if (acknowledged) return publicCallbackReceipt(lastReceipt)
      if (ackAttempt >= attempts) return publicCallbackReceipt(lastReceipt)
      await sleepImpl(delayFor(ackAttempt))
    }
    return publicCallbackReceipt(lastReceipt)
  }

  return {
    connectorId: id,
    agent: recipient,
    capabilities: [...supported],
    supports,
    acknowledge,
    wake,
    proof: CALLBACK_BOUNDARY_PROOF,
    receipts: () => [...seenReceipts.values()].map(publicCallbackReceipt),
    receipt: deliveryId => {
      const receipt = seenReceipts.get(String(deliveryId || ''))
      return receipt ? publicCallbackReceipt(receipt) : null
    },
  }
}

export function createCallbackRegistration({
  connector,
  agent,
  capabilities,
  onEvent,
  now,
  maxAttempts,
  retryBaseMs,
  maxRetryMs,
  deliveryLookup,
  receipts,
} = {}) {
  return createCallbackAdapter({
    connectorId: connector?.id || connector?.connectorId,
    agent: agent || connector?.agent,
    sessionId: connector?.sessionId,
    capabilities: capabilities === undefined ? connector?.capabilities : capabilities,
    onEvent,
    now,
    maxAttempts,
    retryBaseMs,
    maxRetryMs,
    deliveryLookup,
    receipts,
  })
}