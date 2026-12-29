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

export function createEventWakeCallbacks({ harness, store } = {}) {
  if (!harness || typeof harness.deliveryForCallback !== 'function' ||
      typeof harness.callbackSession !== 'function' || typeof harness.ack !== 'function') {
    throw new Error('Harness event-wake callbacks need an authenticated delivery reader and ACK path.')
  }
  if (!store || typeof store.taskById !== 'function' || !store.data ||
      !Array.isArray(store.data.harnessDeliveries)) {
    throw new Error('Harness event-wake callbacks need the durable store.')
  }
  // One active callback per connector. A new authenticated session replaces
  // the prior registration, preventing two sessions from executing one delivery.
  const adapters = new Map()
  // Execution is serialized per connector delivery across registration
  // generations. Without this, an old callback already in flight and a wake on
  // the replacement adapter would both execute the same delivery.
  const executions = new Map()

  function keyFor(connectorId, agent) {
    return `${String(connectorId || '')}\n${String(agent || '').trim().toLowerCase()}`
  }

  function executionKeyFor(connectorId, agent, deliveryId) {
    return `${keyFor(connectorId, agent)}\n${String(deliveryId || '')}`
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
      delivery => delivery.id === deliveryId,
    ) || null
    const adapter = createCallbackAdapter({
      connectorId: connector.id,
      agent: connector.agent,
      sessionId: session.sessionId,
      capabilities: scope,
      onEvent,
      maxAttempts,
      retryBaseMs,
      maxRetryMs,
      deliveryLookup,
    })
    const callbackId = randomUUID()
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
        try { await previous } catch { /* The replacement may retry unacknowledged work. */ }
      }
      // Re-read after waiting for an earlier registration. If its callback
      // already acknowledged the delivery, this adapter must not call onEvent.
      const current = harness.deliveryForCallback({
        sessionId: session.sessionId,
        connectorId: session.connector.id,
        agent: session.connector.agent,
        deliveryId,
      })
      return entry.adapter.wake(current, {
        ack: proof => harness.ack({
          ...proof,
          sessionId: session.sessionId,
          actor: session.connector.agent,
        }),
      })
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
    adapters.clear()
    executions.clear()
  }

  return { register, wake, remove, list, close }
}
