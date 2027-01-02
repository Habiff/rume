// Universal harness connection and event-driven task delivery contract.
//
// A connector is not an owner and is not a chat bridge. It is a versioned,
// owner-authorized capability endpoint for one agent. The agent API key proves
// the sender name; a separate connector secret proves this installation. The
// owner chooses the bounded capabilities and expiry. Events are durable and
// cursor-addressed; ACK, start and result remain distinct authenticated steps.
//
// The connector transport is deliberately simple HTTP long-poll so any harness
// can implement it without a browser, GUI automation or a closed-vendor API.
// It proves event delivery to a real connector, not that a model read or ran a
// task. The receiver must still acknowledge, start and report a result.
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createEventWakeCallbacks, CALLBACK_BOUNDARY_PROOF } from './harness-event-wake.mjs'

export const HARNESS_CONTRACT_VERSION = 1
export const HARNESS_ONLINE_WINDOW_MS = 30_000
export const HARNESS_SESSION_MS = 15 * 60 * 1000
export const HARNESS_DEFAULT_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const HARNESS_MAX_TTL_MS = 365 * 24 * 60 * 60 * 1000
export const HARNESS_HEARTBEAT_SECONDS = 10
export const HARNESS_MAX_EVENTS = 2000
export const HARNESS_MAX_DELIVERIES = 2000
export const HARNESS_MAX_CHALLENGES = 200

const TASK_CAPABILITIES = ['receipt.sum', 'review']
const TERMINAL_DELIVERIES = new Set(['completed', 'failed', 'cancelled', 'expired', 'superseded'])

function harnessError(message, status = 400, code = 'harness-error') {
  const error = new Error(message)
  error.status = status
  error.code = code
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

function secretVerifier(secret) {
  return createHmac('sha256', 'rume-harness-secret-v1').update(String(secret)).digest('hex')
}

export function secretProof(secret, challenge) {
  const canonical = [
    'RUME-HARNESS-v1',
    challenge.connectorId,
    challenge.nonce,
    String(challenge.expiresAt),
    challenge.agent,
  ].join('\n')
  return createHmac('sha256', secretVerifier(secret)).update(canonical).digest('hex')
}

function proofFromVerifier(verifier, challenge) {
  const canonical = [
    'RUME-HARNESS-v1',
    challenge.connectorId,
    challenge.nonce,
    String(challenge.expiresAt),
    challenge.agent,
  ].join('\n')
  return createHmac('sha256', String(verifier)).update(canonical).digest('hex')
}

function proofMatches(expected, given) {
  const a = Buffer.from(String(expected || ''))
  const b = Buffer.from(String(given || ''))
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b)
}

function normalizeCapabilities(value, allowed) {
  if (!Array.isArray(value) || !value.length || value.length > 10) {
    throw harnessError('capabilities must contain 1-10 task capabilities.', 400, 'invalid-capabilities')
  }
  const permitted = new Set(Array.isArray(allowed) && allowed.length ? allowed : ['receipt.sum'])
  const out = []
  for (const raw of value) {
    if (typeof raw !== 'string' || !TASK_CAPABILITIES.includes(raw) || !permitted.has(raw)) {
      throw harnessError('Capability is not granted to this agent.', 403, 'capability-forbidden')
    }
    if (!out.includes(raw)) out.push(raw)
  }
  return out
}

function isConnectorLive(connector, now = Date.now()) {
  if (!connector || connector.state !== 'active' || connector.paused) return false
  if (!connector.expiresAt || now >= Date.parse(connector.expiresAt)) return false
  const seen = Date.parse(connector.lastSeenAt || '')
  return Number.isFinite(seen) && now - seen <= HARNESS_ONLINE_WINDOW_MS
}

function isConnectorLiveSession(connector, session, now = Date.now()) {
  if (!isConnectorLive(connector, now)) return false
  if (!session || session.reportingOnly || now >= session.expiresAt) return false
  return true
}

function publicConnector(connector, now = Date.now()) {
  if (!connector) return null
  const {
    secretVerifier,
    ...safe
  } = connector
  return {
    ...safe,
    secretRef: `connector:${connector.id}:secret`,
    connected: isConnectorLive(connector, now),
  }
}

function validateStored(data) {
  for (const key of ['harnessConnectors', 'harnessEvents', 'harnessDeliveries', 'harnessChallenges']) {
    if (data[key] === undefined) data[key] = []
    if (!Array.isArray(data[key])) throw new Error(`Invalid harness ${key} storage.`)
  }
  if (!Number.isSafeInteger(data.harnessSeq) || data.harnessSeq < 0) data.harnessSeq = 0
  for (const connector of data.harnessConnectors) {
    if (!connector || typeof connector.id !== 'string' || typeof connector.agent !== 'string' ||
        typeof connector.secretVerifier !== 'string' || !connector.secretVerifier || !Array.isArray(connector.capabilities)) {
      throw new Error('Invalid harness connector record.')
    }
  }
  for (const event of data.harnessEvents) {
    if (!event || typeof event.id !== 'string' || !Number.isSafeInteger(event.seq) || event.seq < 0 ||
        typeof event.connectorId !== 'string' || typeof event.taskId !== 'string') {
      throw new Error('Invalid harness event record.')
    }
  }
  for (const delivery of data.harnessDeliveries) {
    if (!delivery || typeof delivery.id !== 'string' || typeof delivery.eventId !== 'string' ||
        typeof delivery.taskId !== 'string' || typeof delivery.connectorId !== 'string') {
      throw new Error('Invalid harness delivery record.')
    }
  }
}

export function createHarness({ store, keys, grants = {}, taskRequest, now = () => Date.now() } = {}) {
  if (!store || !keys || typeof taskRequest !== 'function') {
    throw new Error('Harness needs store, agent keys and the task API.')
  }
  const data = store.data
  validateStored(data)
  // RumeStore marks in-flight tasks unknown before the harness opens. Bring
  // the corresponding transport record to the same honest state: polling must
  // not present it as fresh work, while the original connector can still
  // reconcile its result. Never overwrite a terminal delivery.
  let reconciledUnknown = false
  for (const delivery of data.harnessDeliveries) {
    if (TERMINAL_DELIVERIES.has(delivery.state)) continue
    const task = data.tasks.find(item => item.id === delivery.taskId)
    if (task?.state !== 'unknown' || delivery.state === 'unknown') continue
    delivery.state = 'unknown'
    reconciledUnknown = true
  }
  if (reconciledUnknown) store.touch()
  const sessions = new Map()
  const waiters = new Map()
  const callbackAcks = new Map()
  let callbackRegistrations = null

  const nowMs = () => now()
  const nowIso = () => new Date(nowMs()).toISOString()
  const connectorById = id => data.harnessConnectors.find(connector => connector.id === id) || null
  const connectorForAgent = agent => data.harnessConnectors.find(
    connector => connector.agent === agent && connector.state !== 'revoked',
  ) || null
  const deliveryById = id => data.harnessDeliveries.find(delivery => delivery.id === id) || null
  const eventById = id => data.harnessEvents.find(event => event.id === id) || null
  const allowedScopesFor = agent => Array.isArray(grants[agent]) ? grants[agent] : ['receipt.sum']

  function persist() {
    store.touch()
  }

  function prune() {
    if (data.harnessEvents.length > HARNESS_MAX_EVENTS) data.harnessEvents = data.harnessEvents.slice(-HARNESS_MAX_EVENTS)
    if (data.harnessDeliveries.length > HARNESS_MAX_DELIVERIES) {
      data.harnessDeliveries = data.harnessDeliveries.slice(-HARNESS_MAX_DELIVERIES)
    }
    if (data.harnessChallenges.length > HARNESS_MAX_CHALLENGES) {
      data.harnessChallenges = data.harnessChallenges.slice(-HARNESS_MAX_CHALLENGES)
    }
  }

  function invalidateSessions(connectorId, preserveForResult = true) {
    for (const [id, session] of sessions) {
      if (session.connectorId !== connectorId) continue
      if (preserveForResult) session.reportingOnly = true
      else sessions.delete(id)
    }
  }

  function requireConnectorForActor(connectorId, actor) {
    const connector = connectorById(connectorId)
    if (!connector) throw harnessError('Connector not found.', 404, 'connector-not-found')
    if (connector.agent !== actor) throw harnessError('Connector belongs to another agent.', 403, 'agent-key-mismatch')
    return connector
  }

  function requireConnectorUsable(connector, allowReporting = false) {
    if (!connector) throw harnessError('Connector not found.', 404, 'connector-not-found')
    if (connector.state === 'revoked' && !allowReporting) {
      throw harnessError('Connector is revoked.', 403, 'connector-revoked')
    }
    if (!allowReporting && connector.paused) throw harnessError('Connector is paused.', 403, 'connector-paused')
    if (connector.expiresAt && nowMs() >= Date.parse(connector.expiresAt) && !allowReporting) {
      throw harnessError('Connector credential expired.', 403, 'connector-expired')
    }
    if (connector.state === 'revoked' && allowReporting) {
      const at = nowMs()
      for (const delivery of data.harnessDeliveries) {
        if (delivery.connectorId !== connector.id || TERMINAL_DELIVERIES.has(delivery.state)) continue
        const task = data.tasks.find(item => item.id === delivery.taskId)
        if (!task || ['queued'].includes(task.state)) {
          markDeliveryTerminal(delivery, 'cancelled', new Date(at).toISOString())
          continue
        }
        if (task.state === 'completed' || task.state === 'failed') {
          delivery.state = task.state
          if (task.state === 'completed') delivery.completedAt ||= task.completedAt
          else delivery.failedAt ||= task.failedAt
        }
      }
    }
    return connector
  }

  function requireSession(sessionId, actor, reporting = false) {
    const session = sessions.get(String(sessionId || ''))
    if (!session || session.agent !== actor) {
      throw harnessError('Harness session is not valid for this agent.', 403, 'session-invalid')
    }
    const connector = requireConnectorForActor(session.connectorId, actor)
    requireConnectorUsable(connector, reporting || session.reportingOnly)
    if (!reporting && !session.reportingOnly && nowMs() >= session.expiresAt) {
      throw harnessError('Harness session expired; reconnect.', 403, 'session-expired')
    }
    return { session, connector }
  }

  function touchSession(session, connector) {
    const at = nowMs()
    session.lastSeenAt = at
    session.expiresAt = Math.min(Date.parse(connector.expiresAt) || at + HARNESS_SESSION_MS, at + HARNESS_SESSION_MS)
    connector.lastSeenAt = new Date(at).toISOString()
    connector.updatedAt = connector.lastSeenAt
  }

  function register({ agent, capabilities, ttlMs } = {}) {
    const name = String(agent || '').trim().toLowerCase()
    if (!keys.has(name)) throw harnessError('Agent has no per-agent key.', 403, 'bound-key-required')
    if (connectorForAgent(name)) throw harnessError('Agent already has an active connector.', 409, 'connector-exists')
    const allowed = allowedScopesFor(name)
    const scope = normalizeCapabilities(capabilities === undefined ? allowed : capabilities, allowed)
    const ttl = ttlMs === undefined ? HARNESS_DEFAULT_TTL_MS : Number(ttlMs)
    if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > HARNESS_MAX_TTL_MS) {
      throw harnessError('ttlMs must be a positive integer up to one year.', 400, 'invalid-ttl')
    }
    const at = nowMs()
    const secret = randomBytes(32).toString('base64url')
    const connector = {
      id: randomUUID(),
      version: HARNESS_CONTRACT_VERSION,
      agent: name,
      capabilities: scope,
      secretVerifier: secretVerifier(secret),
      state: 'active',
      paused: false,
      createdAt: new Date(at).toISOString(),
      updatedAt: new Date(at).toISOString(),
      expiresAt: new Date(at + ttl).toISOString(),
      lastSeenAt: null,
      rotatedAt: null,
      revokedAt: null,
    }
    data.harnessConnectors.push(connector)
    persist()
    return { connector: publicConnector(connector, at), secret }
  }

  function listConnectors() {
    const at = nowMs()
    return { connectors: data.harnessConnectors.map(connector => publicConnector(connector, at)) }
  }

  function rotate({ connectorId } = {}) {
    const connector = connectorById(connectorId)
    if (!connector) throw harnessError('Connector not found.', 404, 'connector-not-found')
    const at = nowMs()
    const secret = randomBytes(32).toString('base64url')
    connector.secretVerifier = secretVerifier(secret)
    connector.rotatedAt = new Date(at).toISOString()
    connector.updatedAt = connector.rotatedAt
    invalidateSessions(connector.id, false)
    persist()
    return { connector: publicConnector(connector, at), secret }
  }

  function revoke({ connectorId, reason = '' } = {}) {
    const connector = connectorById(connectorId)
    if (!connector) throw harnessError('Connector not found.', 404, 'connector-not-found')
    const at = nowMs()
    connector.state = 'revoked'
    connector.revokedAt = new Date(at).toISOString()
    connector.updatedAt = connector.revokedAt
    connector.revokeReason = String(reason || '').slice(0, 200) || null
    invalidateSessions(connector.id, true)
    persist()
    return { connector: publicConnector(connector, at), revoked: true }
  }

  function setPaused({ connectorId, paused } = {}) {
    if (typeof paused !== 'boolean') throw harnessError('paused must be true or false.', 400, 'invalid-paused')
    const connector = connectorById(connectorId)
    if (!connector) throw harnessError('Connector not found.', 404, 'connector-not-found')
    const at = nowMs()
    connector.paused = paused
    connector.updatedAt = new Date(at).toISOString()
    if (paused) invalidateSessions(connector.id, true)
    persist()
    return { connector: publicConnector(connector, at), paused }
  }

  function setCapabilities({ connectorId, capabilities } = {}) {
    const connector = connectorById(connectorId)
    if (!connector) throw harnessError('Connector not found.', 404, 'connector-not-found')
    connector.capabilities = normalizeCapabilities(capabilities, allowedScopesFor(connector.agent))
    connector.updatedAt = nowIso()
    persist()
    return { connector: publicConnector(connector) }
  }

  function issueChallenge({ connectorId, actor } = {}) {
    const connector = requireConnectorForActor(connectorId, actor)
    requireConnectorUsable(connector)
    const at = nowMs()
    data.harnessChallenges = data.harnessChallenges.filter(
      challenge => !challenge.used && Number(challenge.expiresAt) > at - 60_000,
    )
    const challenge = {
      id: randomUUID(),
      connectorId: connector.id,
      agent: connector.agent,
      nonce: randomBytes(24).toString('base64url'),
      expiresAt: at + 60_000,
      used: false,
      createdAt: new Date(at).toISOString(),
    }
    data.harnessChallenges.push(challenge)
    prune()
    persist()
    return {
      version: HARNESS_CONTRACT_VERSION,
      connectorId: connector.id,
      agent: connector.agent,
      nonce: challenge.nonce,
      expiresAt: challenge.expiresAt,
      algorithm: 'hmac-sha256',
      canonical: 'RUME-HARNESS-v1\nconnectorId\nnonce\nexpiresAt\nagent',
    }
  }

  function connect({ connectorId, nonce, proof, actor } = {}) {
    const connector = requireConnectorForActor(connectorId, actor)
    requireConnectorUsable(connector)
    const at = nowMs()
    const challenge = data.harnessChallenges.find(
      entry => entry.connectorId === connector.id && entry.nonce === String(nonce || ''),
    )
    const expiresAt = Number(challenge?.expiresAt)
    if (!challenge || challenge.used || !Number.isFinite(expiresAt) || expiresAt <= at) {
      throw harnessError('Challenge is invalid or expired.', 403, 'challenge-invalid')
    }
    challenge.used = true
    challenge.usedAt = new Date(at).toISOString()
    const expected = proofFromVerifier(connector.secretVerifier, challenge)
    if (!proofMatches(expected, proof)) {
      persist()
      throw harnessError('Connector proof rejected.', 403, 'proof-invalid')
    }
    const session = {
      id: `${randomUUID()}.${randomBytes(16).toString('base64url')}`,
      connectorId: connector.id,
      agent: connector.agent,
      createdAt: at,
      lastSeenAt: at,
      expiresAt: Math.min(Date.parse(connector.expiresAt) || at + HARNESS_SESSION_MS, at + HARNESS_SESSION_MS),
      reportingOnly: false,
    }
    sessions.set(session.id, session)
    connector.lastSeenAt = new Date(at).toISOString()
    connector.updatedAt = connector.lastSeenAt
    persist()
    deliverQueuedFor(connector)
    return {
      version: HARNESS_CONTRACT_VERSION,
      sessionId: session.id,
      connectorId: connector.id,
      agent: connector.agent,
      capabilities: [...connector.capabilities],
      heartbeatSeconds: HARNESS_HEARTBEAT_SECONDS,
      serverTime: new Date(at).toISOString(),
      sessionExpiresAt: new Date(session.expiresAt).toISOString(),
      connectorExpiresAt: connector.expiresAt,
      cursor: 0,
    }
  }

  function heartbeat({ sessionId, actor } = {}) {
    const { session, connector } = requireSession(sessionId, actor)
    touchSession(session, connector)
    const delivered = deliverQueuedFor(connector)
    persist()
    return {
      ok: true,
      connectorId: connector.id,
      agent: connector.agent,
      serverTime: nowIso(),
      sessionExpiresAt: new Date(session.expiresAt).toISOString(),
      cursor: data.harnessSeq,
      delivered,
    }
  }

  function connectorCanTake(connector, task) {
    if (!connector || !task || task.state !== 'queued') return false
    if (task.approvalRequired && task.approval?.state !== 'approved') return false
    if (!task.expiresAt || nowMs() >= Date.parse(task.expiresAt)) return false
    if (!isConnectorLive(connector, nowMs())) return false
    if (![...sessions.values()].some(session => session.connectorId === connector.id && !session.reportingOnly && nowMs() < session.expiresAt)) return false
    return task.capabilityScope.every(scope => connector.capabilities.includes(scope))
  }

  function appendTaskEvent(task) {
    const stored = store.taskById(task.id)
    if (!stored) return false
    const connector = connectorForAgent(stored.recipient)
    if (!connectorCanTake(connector, stored)) return false
    for (const prior of data.harnessDeliveries) {
      if (prior.taskId !== stored.id || prior.connectorId !== connector.id) continue
      if (prior.attemptId !== stored.attemptId && !TERMINAL_DELIVERIES.has(prior.state)) {
        prior.state = 'superseded'
        prior.supersededAt = nowIso()
      }
    }
    const at = nowMs()
    const event = {
      id: randomUUID(),
      seq: ++data.harnessSeq,
      version: HARNESS_CONTRACT_VERSION,
      type: 'task.available',
      taskId: stored.id,
      connectorId: connector.id,
      agent: stored.recipient,
      attemptId: stored.attemptId,
      correlationId: stored.correlationId,
      capabilityScope: [...stored.capabilityScope],
      payload: clone(stored.payload),
      expiresAt: stored.expiresAt,
      createdAt: new Date(at).toISOString(),
    }
    const delivery = {
      id: randomUUID(),
      eventId: event.id,
      taskId: stored.id,
      connectorId: connector.id,
      agent: stored.recipient,
      attemptId: stored.attemptId,
      correlationId: stored.correlationId,
      state: 'queued',
      createdAt: new Date(at).toISOString(),
      expiresAt: stored.expiresAt,
      deliveredAt: null,
      acknowledgedAt: null,
      startedAt: null,
      completedAt: null,
      failedAt: null,
      resultIdempotencyKey: null,
    }
    data.harnessEvents.push(event)
    data.harnessDeliveries.push(delivery)
    stored.nativeEventId = event.id
    prune()
    return true
  }

  function wakeWaiters(connectorId) {
    for (const wake of [...(waiters.get(connectorId) || [])]) wake()
  }

  function supersedeOldAttempts(task) {
    let changed = false
    for (const delivery of data.harnessDeliveries) {
      if (delivery.taskId !== task.id) continue
      if (delivery.attemptId === task.attemptId) continue
      if (TERMINAL_DELIVERIES.has(delivery.state)) continue
      delivery.state = 'superseded'
      delivery.supersededAt = nowIso()
      changed = true
    }
    if (changed && task.nativeEventId) {
      const current = data.harnessDeliveries.find(item => item.eventId === task.nativeEventId)
      if (!current || current.attemptId !== task.attemptId) task.nativeEventId = null
    }
    return changed
  }

  function onTasks(tasks) {
    const handled = new Set()
    const events = []
    let changed = false
    for (const task of Array.isArray(tasks) ? tasks : []) {
      if (!task?.id) continue
      if (supersedeOldAttempts(task)) changed = true
      if (task.state !== 'queued') continue
      if (task.nativeEventId) {
        const delivery = data.harnessDeliveries.find(item => item.eventId === task.nativeEventId)
        if (delivery && delivery.attemptId === task.attemptId && !TERMINAL_DELIVERIES.has(delivery.state)) {
          handled.add(task.id)
          continue
        }
      }
      if (appendTaskEvent(task)) {
        handled.add(task.id)
        const event = data.harnessEvents.find(item => item.id === task.nativeEventId)
        if (event) events.push(event)
        changed = true
      }
    }
    if (changed) persist()
    for (const event of events) wakeWaiters(event.connectorId)
    return handled
  }

  function deliverQueuedFor(connector) {
    if (!connector || connector.state !== 'active' || connector.paused) return 0
    if (connector.expiresAt && nowMs() >= Date.parse(connector.expiresAt)) return 0
    const mine = data.tasks.filter(task => task.recipient === connector.agent && task.state === 'queued')
    return onTasks(mine).size
  }

  function sweep() {
    return { handled: onTasks(data.tasks).size }
  }

  function isTaskWakeable(name) {
    const connector = connectorForAgent(name)
    if (!connector || !isConnectorLive(connector, nowMs())) return false
    return [...sessions.values()].some(
      session => session.connectorId === connector.id && !session.reportingOnly && nowMs() < session.expiresAt,
    )
  }

  function isTaskWakeableFor(name, capabilityScope) {
    const connector = connectorForAgent(name)
    if (!connector || !isConnectorLive(connector, nowMs())) return false
    const hasSession = [...sessions.values()].some(
      session => session.connectorId === connector.id && !session.reportingOnly && nowMs() < session.expiresAt,
    )
    if (!hasSession) return false
    return (capabilityScope || []).every(scope => connector.capabilities.includes(scope))
  }

  function waitForEvent(connectorId, timeoutMs, signal) {
    return new Promise(resolve => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        const set = waiters.get(connectorId)
        if (set) {
          set.delete(wake)
          if (!set.size) waiters.delete(connectorId)
        }
        signal?.removeEventListener?.('abort', finish)
        resolve()
      }
      const wake = () => finish()
      const set = waiters.get(connectorId) || new Set()
      set.add(wake)
      waiters.set(connectorId, set)
      const timer = setTimeout(finish, Math.max(0, timeoutMs))
      signal?.addEventListener?.('abort', finish, { once: true })
    })
  }

  function eventForDelivery(delivery) {
    const event = eventById(delivery.eventId)
    const task = data.tasks.find(item => item.id === delivery.taskId) || null
    return { event, task }
  }

  function markDeliveryTerminal(delivery, state, at) {
    delivery.state = state
    if (state === 'completed') delivery.completedAt = at
    if (state === 'failed') delivery.failedAt = at
    if (state === 'cancelled' || state === 'expired') delivery.completedAt = at
  }

  async function poll({ sessionId, actor, after = 0, wait = 0, limit = 20, signal } = {}) {
    const { session, connector } = requireSession(sessionId, actor)
    if (session.reportingOnly) throw harnessError('Connector is paused or revoked.', 403, 'connector-paused')
    touchSession(session, connector)
    const cursor = Math.max(0, Math.trunc(Number(after) || 0))
    const max = clampInt(limit, 1, 50, 20)
    let changed = false
    const read = () => {
      const at = nowMs()
      const events = []
      for (const event of data.harnessEvents) {
        if (event.connectorId !== connector.id || event.seq <= cursor) continue
        const delivery = data.harnessDeliveries.find(item => item.eventId === event.id)
        const task = data.tasks.find(item => item.id === event.taskId)
        if (!delivery || !task) continue
        if (TERMINAL_DELIVERIES.has(delivery.state)) continue
        // A restarted receiver may have performed the work before its outcome
        // was recorded. Do not present that uncertain execution as fresh work
        // to poll. The same authenticated connector can still resolve it with
        // complete/fail for the original attempt, preserving reconciliation.
        if (delivery.state === 'unknown' || task.state === 'unknown') continue
        if (task.state === 'cancelled' || task.state === 'expired') {
          markDeliveryTerminal(delivery, task.state, nowIso())
          changed = true
          continue
        }
        if (task.state === 'completed' && delivery.state !== 'completed') {
          delivery.state = 'completed'
          delivery.completedAt ||= task.completedAt || nowIso()
          changed = true
          continue
        }
        if (delivery.state === 'queued') {
          delivery.state = 'delivered'
          delivery.deliveredAt ||= new Date(at).toISOString()
          changed = true
        }
        events.push({
          id: event.id,
          seq: event.seq,
          type: event.type,
          version: event.version,
          taskId: task.id,
          deliveryId: delivery.id,
          attemptId: event.attemptId,
          correlationId: event.correlationId,
          capabilityScope: [...event.capabilityScope],
          payload: clone(event.payload),
          expiresAt: event.expiresAt,
          createdAt: event.createdAt,
          state: delivery.state,
        })
        if (events.length >= max) break
      }
      return events
    }
    let events = read()
    const waitSeconds = clampInt(wait, 0, 25, 0)
    if (!events.length && waitSeconds > 0 && !signal?.aborted) {
      await waitForEvent(connector.id, waitSeconds * 1000, signal)
      if (signal?.aborted) return { events: [], count: 0, cursor, serverTime: nowIso() }
      events = read()
    }
    touchSession(session, connector)
    persist()
    return {
      events,
      count: events.length,
      cursor: events.length ? events[events.length - 1].seq : cursor,
      serverTime: nowIso(),
      sessionExpiresAt: new Date(session.expiresAt).toISOString(),
    }
  }

  function requireDelivery(session, { eventId, deliveryId, taskId, attemptId, correlationId } = {}) {
    const delivery = deliveryById(deliveryId)
    if (!delivery || delivery.connectorId !== session.connectorId || delivery.agent !== session.agent) {
      throw harnessError('Delivery not found for this connector.', 404, 'delivery-not-found')
    }
    const { event, task } = eventForDelivery(delivery)
    if (!event || event.id !== eventId || !task || task.id !== taskId) {
      throw harnessError('Event, delivery and task do not match.', 409, 'event-mismatch')
    }
    if (attemptId !== undefined && attemptId !== event.attemptId) {
      throw harnessError('Stale attempt.', 409, 'attempt-mismatch')
    }
    if (correlationId !== undefined && correlationId !== event.correlationId) {
      throw harnessError('Correlation id does not match.', 409, 'correlation-mismatch')
    }
    return { delivery, event, task }
  }

  async function ack({ sessionId, actor, eventId, deliveryId, taskId, attemptId, correlationId } = {}) {
    const { session, connector } = requireSession(sessionId, actor)
    const { delivery, event, task } = requireDelivery(session, { eventId, deliveryId, taskId, attemptId, correlationId })
    if (!task.capabilityScope.every(scope => connector.capabilities.includes(scope))) {
      throw harnessError('Connector capability was narrowed.', 403, 'capability-forbidden')
    }
    touchSession(session, connector)
    if (session.reportingOnly) throw harnessError('Connector is paused or revoked.', 403, 'connector-paused')
    if (task.state === 'completed' || task.state === 'failed') {
      return { taskId, eventId, deliveryId, state: task.state, duplicate: true }
    }
    if (task.state === 'cancelled' || task.state === 'expired') {
      markDeliveryTerminal(delivery, task.state, nowIso())
      persist()
      return { taskId, eventId, deliveryId, state: task.state, duplicate: false }
    }
    const priorCallbackAck = callbackAcks.get(delivery.id)
    if (priorCallbackAck) {
      return { ...priorCallbackAck, state: task.state, duplicate: true, changed: false }
    }
    if (['acknowledged', 'running'].includes(task.state)) {
      delivery.state = task.state
      delivery.acknowledgedAt ||= task.acknowledgedAt || nowIso()
      persist()
      const response = {
        taskId, eventId, deliveryId,
        state: task.state,
        changed: false,
        duplicate: true,
        acknowledgedAt: task.acknowledgedAt,
      }
      callbackAcks.set(delivery.id, response)
      return response
    }
    const taken = await taskRequest(store, keys, grants, 'agent', connector.agent, { action: 'take' }, {})
    const current = taken.tasks.find(item => item.id === taskId)
    if (!current) throw harnessError('Task is no longer deliverable.', 409, 'invalid-task-transition')
    const result = await taskRequest(store, keys, grants, 'agent', connector.agent, {
      action: 'ack', id: taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    }, {})
    if (['acknowledged', 'running', 'completed'].includes(result.task.state)) {
      delivery.state = result.task.state === 'completed' ? 'completed' : result.task.state
      delivery.acknowledgedAt ||= result.task.acknowledgedAt || nowIso()
      if (result.task.state === 'completed') delivery.completedAt ||= result.task.completedAt
      persist()
    }
    const response = {
      taskId, eventId, deliveryId,
      state: result.task.state,
      changed: !!result.changed,
      duplicate: !result.changed,
      acknowledgedAt: result.task.acknowledgedAt,
    }
    if (['acknowledged', 'running', 'completed'].includes(result.task.state)) {
      callbackAcks.set(delivery.id, response)
    }
    return response
  }

  async function start({ sessionId, actor, eventId, deliveryId, taskId, attemptId, correlationId } = {}) {
    const { session, connector } = requireSession(sessionId, actor)
    const { delivery, event, task } = requireDelivery(session, { eventId, deliveryId, taskId, attemptId, correlationId })
    if (!task.capabilityScope.every(scope => connector.capabilities.includes(scope))) {
      throw harnessError('Connector capability was narrowed.', 403, 'capability-forbidden')
    }
    touchSession(session, connector)
    if (session.reportingOnly) throw harnessError('Connector is paused or revoked.', 403, 'connector-paused')
    const result = await taskRequest(store, keys, grants, 'agent', connector.agent, {
      action: 'start', id: taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    }, {})
    if (result.task.state === 'running') {
      delivery.state = 'running'
      delivery.startedAt ||= result.task.startedAt || nowIso()
      persist()
    }
    return {
      taskId, eventId, deliveryId,
      state: result.task.state,
      changed: !!result.changed,
      duplicate: !result.changed,
      startedAt: result.task.startedAt,
    }
  }

  async function reportResult({
    sessionId, actor, eventId, deliveryId, taskId, attemptId, correlationId, idempotencyKey, result,
  } = {}) {
    const { session, connector } = requireSession(sessionId, actor, true)
    const { delivery, event } = requireDelivery(session, { eventId, deliveryId, taskId, attemptId, correlationId })
    const key = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : ''
    if (!key || key.length > 120) throw harnessError('idempotencyKey is required.', 400, 'idempotency-key-required')
    if (delivery.resultIdempotencyKey && delivery.resultIdempotencyKey !== key) {
      throw harnessError('Result idempotency key differs from the first report.', 409, 'idempotency-conflict')
    }
    const response = await taskRequest(store, keys, grants, 'agent', connector.agent, {
      action: 'complete', id: taskId, attemptId: event.attemptId, correlationId: event.correlationId, result,
    }, {})
    delivery.resultIdempotencyKey = key
    if (response.task.state === 'completed') {
      delivery.state = 'completed'
      delivery.completedAt ||= response.task.completedAt || nowIso()
    } else if (response.task.state === 'unknown') {
      delivery.state = 'unknown'
    } else if (['expired', 'cancelled'].includes(response.task.state)) {
      markDeliveryTerminal(delivery, response.task.state, nowIso())
    }
    persist()
    return {
      taskId, eventId, deliveryId,
      state: response.task.state,
      late: !!response.late,
      duplicate: !!response.duplicate || response.changed === false,
      changed: !!response.changed,
      result: response.task.result,
      lateResult: response.task.lateResult,
    }
  }

  async function reportFailure({
    sessionId, actor, eventId, deliveryId, taskId, attemptId, correlationId, idempotencyKey, failure,
  } = {}) {
    const { session, connector } = requireSession(sessionId, actor, true)
    const { delivery, event } = requireDelivery(session, { eventId, deliveryId, taskId, attemptId, correlationId })
    const key = typeof idempotencyKey === 'string' ? idempotencyKey.trim() : ''
    if (!key || key.length > 120) throw harnessError('idempotencyKey is required.', 400, 'idempotency-key-required')
    if (delivery.resultIdempotencyKey && delivery.resultIdempotencyKey !== key) {
      throw harnessError('Result idempotency key differs from the first report.', 409, 'idempotency-conflict')
    }
    const response = await taskRequest(store, keys, grants, 'agent', connector.agent, {
      action: 'fail', id: taskId, attemptId: event.attemptId, correlationId: event.correlationId, failure,
    }, {})
    delivery.resultIdempotencyKey = key
    if (response.task.state === 'failed') {
      delivery.state = 'failed'
      delivery.failedAt ||= response.task.failedAt || nowIso()
    }
    persist()
    return {
      taskId, eventId, deliveryId,
      state: response.task.state,
      duplicate: !!response.duplicate || response.changed === false,
      changed: !!response.changed,
      failure: response.task.failure,
    }
  }

  function callbackSession({ connectorId, agent, sessionId } = {}) {
    const actor = String(agent || '').trim().toLowerCase()
    if (!actor) throw harnessError('Callback agent is required.', 403, 'agent-required')
    const { session, connector } = requireSession(sessionId, actor)
    if (connector.id !== String(connectorId || '')) {
      throw harnessError('Callback connector does not match the authenticated session.', 403, 'connector-mismatch')
    }
    if (connector.agent !== actor) {
      throw harnessError('Callback recipient does not match the authenticated session.', 403, 'recipient-mismatch')
    }
    if (session.reportingOnly) {
      throw harnessError('Connector is paused or revoked.', 403, 'connector-paused')
    }
    return { sessionId: session.id, connector }
  }

  function deliveryForCallback({ sessionId, connectorId, agent, deliveryId } = {}) {
    const { session, connector } = callbackSession({ connectorId, agent, sessionId })
    const delivery = deliveryById(String(deliveryId || ''))
    if (!delivery || delivery.connectorId !== connector.id || delivery.agent !== connector.agent) {
      throw harnessError('Delivery not found for this connector.', 404, 'delivery-not-found')
    }
    const { event, task } = eventForDelivery(delivery)
    if (!event || !task) throw harnessError('Delivery event is missing.', 404, 'delivery-not-found')
    if (event.connectorId !== connector.id || event.agent !== connector.agent ||
        event.attemptId !== delivery.attemptId || event.correlationId !== delivery.correlationId ||
        task.recipient !== connector.agent || task.attemptId !== delivery.attemptId ||
        task.correlationId !== delivery.correlationId) {
      throw harnessError('Delivery target or correlation does not match this connector.', 403, 'delivery-mismatch')
    }
    if (!task.capabilityScope.every(scope => connector.capabilities.includes(scope))) {
      throw harnessError('Connector capability was narrowed.', 403, 'capability-forbidden')
    }
    if (!task.expiresAt || nowMs() >= Date.parse(task.expiresAt)) {
      throw harnessError('Task expired before callback delivery.', 409, 'task-expired')
    }
    if (TERMINAL_DELIVERIES.has(delivery.state) || ['completed', 'failed', 'cancelled', 'expired'].includes(task.state)) {
      throw harnessError('Delivery is terminal.', 409, 'invalid-task-transition')
    }
    return {
      id: delivery.id,
      deliveryId: delivery.id,
      eventId: event.id,
      taskId: task.id,
      connectorId: connector.id,
      agent: connector.agent,
      attemptId: delivery.attemptId,
      correlationId: delivery.correlationId,
      capabilityScope: [...event.capabilityScope],
      payload: clone(event.payload),
      expiresAt: event.expiresAt,
      state: delivery.state,
      callbackClaim: delivery.callbackClaim ? clone(delivery.callbackClaim) : null,
    }
  }

  function createCallbacks() {
    if (!callbackRegistrations) {
      callbackRegistrations = createEventWakeCallbacks({
        harness: { callbackSession, deliveryForCallback, ack },
        store,
      })
    }
    return callbackRegistrations
  }

  function eventWake(input = {}) {
    return createCallbacks().wake(input)
  }

  function publicState() {
    const at = nowMs()
    return {
      version: HARNESS_CONTRACT_VERSION,
      eventWake: CALLBACK_BOUNDARY_PROOF,
      connectors: data.harnessConnectors.map(connector => publicConnector(connector, at)),
      recentEvents: data.harnessEvents.slice(-100).map(event => ({ ...event })),
      recentDeliveries: data.harnessDeliveries.slice(-100).map(delivery => ({ ...delivery })),
    }
  }

  function close() {
    for (const set of waiters.values()) for (const wake of set) wake()
    waiters.clear()
    sessions.clear()
    callbackAcks.clear()
    callbackRegistrations?.close()
    callbackRegistrations = null
  }

  return {
    version: HARNESS_CONTRACT_VERSION,
    register,
    listConnectors,
    rotate,
    revoke,
    setPaused,
    setCapabilities,
    issueChallenge,
    connect,
    heartbeat,
    poll,
    ack,
    start,
    reportResult,
    reportFailure,
    onTasks,
    sweep,
    isTaskWakeable,
    isTaskWakeableFor,
    callbackSession,
    deliveryForCallback,
    createEventWakeCallbacks: createCallbacks,
    eventWake,
    publicState,
    close,
  }
}

export { CALLBACK_BOUNDARY_PROOF, createEventWakeCallbacks }
export const __test = { secretProof, isConnectorLive, normalizeCapabilities }
