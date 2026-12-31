// Event-wake callbacks are enabled only by the harness host: Rume never opens
// a listener, calls a URL, starts a provider, or reads a credential. A callback
// receives one bounded event after the caller proves its connector session,
// then acknowledges the durable delivery through the same harness ACK path.
import { randomUUID } from 'node:crypto'
import {
  CALLBACK_BOUNDARY_PROOF,
  createCallbackAdapter,
  publicCallbackReceipt,
} from './harness-callback-adapter.mjs'

export { CALLBACK_BOUNDARY_PROOF, publicCallbackReceipt }

const ACK_STATES = new Set(['acknowledged', 'running', 'completed'])
// Registry generations in one process share execution gates for the same
// durable store. A real process restart has no entry here and must rely on the
// persisted claim, failing closed when its outcome is unknown.
const executionRegistries = new WeakMap()
const TERMINAL_STATES = new Set(['completed', 'failed', 'cancelled', 'expired', 'superseded'])

function callbackError(message, code = 'callback-invalid', status = 400) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

function boundedCapabilities(capabilities, connectorCapabilities) {
  if (!Array.isArray(capabilities) || capabilities.length === 0 || capabilities.length > 10) {
    throw callbackError('capabilities must contain 1-10 entries.', 'invalid-capabilities')
  }
  const allowed = new Set(connectorCapabilities)
  const out = []
  for (const raw of capabilities) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw callbackError('capabilities entries must be strings.', 'invalid-capabilities')
    }
    const capability = raw.trim()
    if (!allowed.has(capability)) {
      throw callbackError('Callback capability is not granted to this connector.', 'capability-forbidden', 403)
    }
    if (!out.includes(capability)) out.push(capability)
  }
  if (!out.length) throw callbackError('At least one callback capability is required.', 'invalid-capabilities')
  return out
}

function boundedCallbackClaim(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const deliveryId = String(value.deliveryId || '').slice(0, 120)
  const eventId = String(value.eventId || '').slice(0, 120)
  const taskId = String(value.taskId || '').slice(0, 120)
  const sessionId = String(value.sessionId || '').slice(0, 120)
  const callbackId = String(value.callbackId || '').slice(0, 120)
  const attemptId = String(value.attemptId || '').slice(0, 120)
  const correlationId = String(value.correlationId || '').slice(0, 120)
  if (!deliveryId || !sessionId || !callbackId || !attemptId || !correlationId) return null
  const state = ['entered', 'accepted', 'rejected'].includes(value.state)
    ? value.state
    : 'entered'
  return {
    deliveryId,
    eventId,
    taskId,
    sessionId,
    callbackId,
    attemptId,
    correlationId,
    state,
    accepted: value.accepted === true,
    attempt: Number.isSafeInteger(value.attempt) ? value.attempt : 1,
    reason: typeof value.reason === 'string' ? value.reason.slice(0, 120) : null,
    claimedAt: typeof value.claimedAt === 'string' ? value.claimedAt.slice(0, 80) : null,
    settledAt: typeof value.settledAt === 'string' ? value.settledAt.slice(0, 80) : null,
  }
}

export function createEventWakeCallbacks({ harness, store } = {}) {
  if (!harness || typeof harness.deliveryForCallback !== 'function' ||
      typeof harness.callbackSession !== 'function' || typeof harness.ack !== 'function') {
    throw new Error('Harness event-wake callbacks need an authenticated delivery reader and ACK path.')
  }
  if (!store || typeof store.taskById !== 'function' || !store.data ||
      !Array.isArray(store.data.harnessDeliveries)) {
    throw new Error('Harness event-wake callbacks need the durable store.')
  }
  const persist = typeof store.touch === 'function' ? () => { store.touch() } : () => {}
  // One active callback per connector. A new authenticated session replaces
  // the prior registration, preventing two sessions from executing one delivery.
  const adapters = new Map()
  // Execution is serialized per durable store and connector delivery across
  // registration generations in this process. A different process cannot share
  // this gate; its persisted claim is the durable authority instead.
  let executions = executionRegistries.get(store)
  if (!executions) {
    executions = new Map()
    executionRegistries.set(store, executions)
  }

  function keyFor(connectorId, agent) {
    return `${String(connectorId || '')}\n${String(agent || '').trim().toLowerCase()}`
  }

  function executionKeyFor(connectorId, agent, deliveryId) {
    return `${keyFor(connectorId, agent)}\n${String(deliveryId || '')}`
  }

  function storedDeliveryFor(connectorId, deliveryId) {
    return store.data.harnessDeliveries.find(
      item => item.id === deliveryId && item.connectorId === connectorId,
    ) || null
  }

  function deliveryIdentity(delivery) {
    return {
      deliveryId: String(delivery?.deliveryId || delivery?.id || ''),
      eventId: String(delivery?.eventId || delivery?.event?.id || ''),
      taskId: String(delivery?.taskId || delivery?.task?.id || ''),
      attemptId: String(delivery?.attemptId || delivery?.event?.attemptId || ''),
      correlationId: String(delivery?.correlationId || delivery?.event?.correlationId || ''),
    }
  }

  function claimFor(session, callbackId, delivery) {
    const identity = deliveryIdentity(delivery)
    if (!identity.deliveryId || !identity.attemptId || !identity.correlationId) {
      throw callbackError('Delivery identity is incomplete.', 'delivery-invalid', 409)
    }
    const stored = storedDeliveryFor(session.connector.id, identity.deliveryId)
    if (!stored) throw callbackError('Delivery not found for this connector.', 'delivery-not-found', 404)
    const existing = boundedCallbackClaim(stored.callbackClaim)
    if (stored.callbackClaim !== undefined && stored.callbackClaim !== null && !existing) {
      throw callbackError('Stored callback claim is invalid.', 'callback-claim-invalid', 409)
    }
    if (existing) {
      if (existing.deliveryId !== identity.deliveryId ||
          existing.attemptId !== identity.attemptId ||
          existing.correlationId !== identity.correlationId) {
        throw callbackError('Callback claim does not match this delivery.', 'callback-claim-mismatch', 409)
      }
      return { claim: existing, entered: true }
    }
    const claim = {
      ...identity,
      sessionId: session.sessionId,
      callbackId,
      state: 'entered',
      accepted: false,
      attempt: 1,
      reason: null,
      claimedAt: new Date().toISOString(),
      settledAt: null,
    }
    stored.callbackClaim = claim
    // Persist synchronously before handing any event to caller-controlled code.
    try {
      persist()
    } catch {
      throw callbackError('Callback claim could not be recorded.', 'callback-claim-failed', 503)
    }
    if (boundedCallbackClaim(stored.callbackClaim)?.callbackId !== callbackId) {
      throw callbackError('Callback claim could not be recorded.', 'callback-claim-failed', 503)
    }
    return { claim: stored.callbackClaim, entered: false }
  }

  function updateClaim(connectorId, deliveryId, callbackId, fields) {
    const stored = storedDeliveryFor(connectorId, deliveryId)
    const claim = boundedCallbackClaim(stored?.callbackClaim)
    if (!stored || !claim || claim.callbackId !== callbackId) return null
    const next = {
      ...claim,
      ...fields,
      callbackId: claim.callbackId,
      deliveryId: claim.deliveryId,
      settledAt: fields.settledAt === undefined ? claim.settledAt : fields.settledAt,
    }
    stored.callbackClaim = next
    try {
      persist()
    } catch {
      // In-memory acceptance is not durable acceptance. Restore the entered
      // claim so a later registry cannot ACK or invoke the caller again.
      stored.callbackClaim = { ...claim, reason: 'callback-claim-persistence-failed' }
      throw callbackError('Callback settlement could not be recorded.', 'callback-claim-persistence-failed', 503)
    }
    const persisted = boundedCallbackClaim(stored.callbackClaim)
    if (!persisted || persisted.state !== next.state ||
        persisted.accepted !== next.accepted || persisted.reason !== next.reason ||
        persisted.settledAt !== next.settledAt) {
      stored.callbackClaim = { ...claim, reason: 'callback-claim-persistence-failed' }
      throw callbackError('Callback settlement could not be recorded.', 'callback-claim-persistence-failed', 503)
    }
    return persisted
  }

  function claimReceipt(session, delivery, claim, fields) {
    const identity = deliveryIdentity(delivery)
    return publicCallbackReceipt({
      ...identity,
      connectorId: session.connector.id,
      agent: session.connector.agent,
      accepted: fields.accepted === true,
      acknowledged: fields.acknowledged === true,
      duplicate: true,
      state: fields.state,
      attempt: Number.isSafeInteger(fields.attempt) ? fields.attempt : (claim?.attempt || 1),
      maxAttempts: 1,
      nextAttemptAt: null,
      reason: fields.reason || null,
      createdAt: new Date().toISOString(),
    })
  }

  function register(input = {}) {
    const { connectorId, agent, sessionId, capabilities, onEvent, maxAttempts, retryBaseMs, maxRetryMs } = input
    if (typeof onEvent !== 'function') {
      throw callbackError('onEvent callback is required.', 'callback-required')
    }
    const session = harness.callbackSession({ connectorId, agent, sessionId })
    const connector = session.connector
    const scope = boundedCapabilities(
      capabilities === undefined ? connector.capabilities : capabilities,
      connector.capabilities,
    )
    const deliveryLookup = deliveryId => store.data.harnessDeliveries.find(
      delivery => delivery.id === deliveryId && delivery.connectorId === connector.id,
    ) || null
    const callbackId = randomUUID()
    const wrappedOnEvent = async event => {
      const identity = deliveryIdentity(event)
      updateClaim(connector.id, identity.deliveryId, callbackId, {
        state: 'entered',
        accepted: false,
        attempt: Number.isSafeInteger(event.attempt) ? event.attempt : 1,
        reason: null,
        settledAt: null,
      })
      let result
      try {
        result = await onEvent(event)
      } catch (error) {
        updateClaim(connector.id, identity.deliveryId, callbackId, {
          state: 'entered',
          accepted: false,
          attempt: Number.isSafeInteger(event.attempt) ? event.attempt : 1,
          reason: String(error?.code || 'callback-failed').slice(0, 120),
          settledAt: null,
        })
        throw error
      }
      const accepted = !(result === false || result?.accepted === false)
      updateClaim(connector.id, identity.deliveryId, callbackId, {
        state: accepted ? 'accepted' : 'rejected',
        accepted,
        attempt: Number.isSafeInteger(event.attempt) ? event.attempt : 1,
        reason: accepted ? null : (typeof result?.reason === 'string' ? result.reason : 'callback-rejected'),
        settledAt: new Date().toISOString(),
      })
      return result
    }
    const adapter = createCallbackAdapter({
      connectorId: connector.id,
      agent: connector.agent,
      sessionId: session.sessionId,
      capabilities: scope,
      onEvent: wrappedOnEvent,
      maxAttempts,
      retryBaseMs,
      maxRetryMs,
      deliveryLookup,
    })
    adapters.set(keyFor(connector.id, connector.agent), {
      callbackId,
      adapter,
      sessionId: session.sessionId,
    })
    return {
      callbackId,
      connectorId: connector.id,
      agent: connector.agent,
      sessionId: session.sessionId,
      capabilities: [...adapter.capabilities],
      proof: CALLBACK_BOUNDARY_PROOF,
    }
  }

  function adapterFor(session) {
    const key = keyFor(session.connector.id, session.connector.agent)
    const entry = adapters.get(key)
    if (!entry || entry.sessionId !== session.sessionId) {
      throw callbackError('No callback adapter is registered for this connector.', 'callback-not-registered', 404)
    }
    return entry
  }

  async function wake(input = {}) {
    const { connectorId, agent, sessionId, deliveryId, callbackId } = input
    const session = harness.callbackSession({ connectorId, agent, sessionId })
    const entry = adapterFor(session)
    if (callbackId !== undefined && callbackId !== entry.callbackId) {
      throw callbackError('Callback id is stale or belongs to another registration.', 'callback-id-mismatch', 409)
    }
    if (!deliveryId || typeof deliveryId !== 'string') {
      throw callbackError('deliveryId is required.', 'delivery-required')
    }
    const delivery = harness.deliveryForCallback({
      sessionId: session.sessionId,
      connectorId: session.connector.id,
      agent: session.connector.agent,
      deliveryId,
    })
    const executionKey = executionKeyFor(session.connector.id, session.connector.agent, deliveryId)
    const task = (async () => {
      const previous = executions.get(executionKey)
      if (previous) {
        try { await previous } catch { /* The replacement may reconcile an earlier entry. */ }
      }
      // Re-read after waiting for an earlier registration. This is the durable
      // source of truth for callback-entry and acknowledgement state.
      const current = harness.deliveryForCallback({
        sessionId: session.sessionId,
        connectorId: session.connector.id,
        agent: session.connector.agent,
        deliveryId,
      })
      const ack = proof => harness.ack({
        ...proof,
        sessionId: session.sessionId,
        actor: session.connector.agent,
      })
      if (ACK_STATES.has(String(current.state || '')) || TERMINAL_STATES.has(String(current.state || ''))) {
        return entry.adapter.wake(current, { ack })
      }
      const claim = claimFor(session, entry.callbackId, current)
      if (claim.entered) {
        // A claim from this process may have been created before caller code
        // ran, so it cannot prove acceptance. If it came from a prior process
        // its outcome is unknown; never ACK it as delivered or invoke a
        // replacement callback. Accepted claims can reconcile their ACK.
        if (claim.claim.state === 'accepted') {
          const attempt = claim.claim.attempt || 1
          try {
            const acknowledgment = await ack({
              deliveryId,
              eventId: current.eventId,
              taskId: current.taskId,
              attemptId: current.attemptId,
              correlationId: current.correlationId,
              idempotencyKey: deliveryId,
              attempt,
            })
            const acknowledged = ACK_STATES.has(acknowledgment?.state) ||
              acknowledgment?.acknowledged === true || acknowledgment?.ok === true
            return claimReceipt(session, current, claim.claim, {
              accepted: true,
              acknowledged,
              state: acknowledgment?.state || (acknowledged ? 'acknowledged' : 'ack-unconfirmed'),
              attempt,
              reason: acknowledged ? null : 'ack-not-confirmed',
            })
          } catch (error) {
            return claimReceipt(session, current, claim.claim, {
              accepted: true,
              acknowledged: false,
              state: 'ack-unconfirmed',
              attempt,
              reason: String(error?.code || 'ack-failed'),
            })
          }
        }
        if (claim.claim.state === 'entered') {
          return claimReceipt(session, current, claim.claim, {
            accepted: false,
            acknowledged: false,
            state: 'callback-outcome-unknown',
            attempt: claim.claim.attempt || 1,
            reason: 'callback-outcome-unknown',
          })
        }
        return claimReceipt(session, current, claim.claim, {
          accepted: false,
          acknowledged: false,
          state: 'rejected',
          attempt: claim.claim.attempt || 1,
          reason: claim.claim.reason || 'callback-rejected',
        })
      }
      return entry.adapter.wake(current, { ack })
    })()
    executions.set(executionKey, task)
    try {
      return await task
    } finally {
      if (executions.get(executionKey) === task) executions.delete(executionKey)
    }
  }

  function remove(input = {}) {
    const session = harness.callbackSession(input)
    const key = keyFor(session.connector.id, session.connector.agent)
    const entry = adapters.get(key)
    if (!entry || entry.sessionId !== session.sessionId) return false
    return adapters.delete(key)
  }

  function list() {
    return [...adapters.values()].map(({ callbackId, adapter }) => ({
      callbackId,
      connectorId: adapter.connectorId,
      agent: adapter.agent,
      capabilities: [...adapter.capabilities],
      receipts: adapter.receipts().length,
      proof: CALLBACK_BOUNDARY_PROOF,
    }))
  }

  function close() {
    // Do not clear executions: an in-flight callback must keep its gate so a
    // replacement cannot execute the same delivery concurrently.
    adapters.clear()
  }

  return { register, wake, remove, list, close }
}
