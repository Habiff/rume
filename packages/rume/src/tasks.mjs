// Durable task bus for Rume.
//
// A task has one immutable ID, one sender, one recipient, a capability scope,
// an immutable payload, and a persistent lifecycle. Transport delivery is not
// execution: only the authenticated recipient can acknowledge, start, and
// complete a task. Every transition is persisted before it is acknowledged.
import { createHash, randomUUID } from 'node:crypto'

export const TASK_STATES = [
  'queued',
  'delivered',
  'acknowledged',
  'running',
  'completed',
  'failed',
  'cancelled',
  'expired',
  'unknown',
]
export const MAX_TASK_PAYLOAD = 16 * 1024
export const MAX_TASK_RESULT = 16 * 1024
export const DEFAULT_TASK_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000

const TERMINAL = new Set(['completed', 'failed', 'cancelled', 'expired'])
const TRANSIENT = new Set(['queued', 'delivered', 'acknowledged', 'running', 'unknown'])

function stable(value) {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function taskFingerprint(input) {
  return createHash('sha256').update(stable(input)).digest('hex')
}

function clone(value) {
  return value === undefined ? null : JSON.parse(JSON.stringify(value))
}

function cleanText(value, max, field, code) {
  if (typeof value !== 'string') throw new Error(field + ' must be a string.' + '|' + code)
  const text = value.trim()
  if (!text) throw new Error(field + ' is required.|' + code)
  if (text.length > max) throw new Error(field + ' must be ' + max + ' characters or fewer.|' + code)
  return text
}

function normalizePayload(value) {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('payload must be a JSON object.|invalid-payload')
  const encoded = JSON.stringify(value)
  if (encoded.length > MAX_TASK_PAYLOAD) throw new Error('payload exceeds the task size limit.|payload-too-large')
  return clone(value)
}

function normalizeCapabilities(value) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 20) throw new Error('capabilityScope must be an array of at most 20 strings.|invalid-capability-scope')
  const seen = new Set()
  const out = []
  for (const raw of value) {
    if (typeof raw !== 'string') throw new Error('capabilityScope entries must be strings.|invalid-capability-scope')
    const item = raw.trim()
    if (!item || item.length > 80) throw new Error('capabilityScope entries must be 1-80 characters.|invalid-capability-scope')
    if (!/^[a-z][a-z0-9_.:-]*$/i.test(item)) throw new Error('Invalid capability scope entry.|invalid-capability-scope')
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
  }
  return out
}

function publicTask(task) {
  return {
    id: task.id,
    sender: task.sender,
    recipient: task.recipient,
    capabilityScope: [...task.capabilityScope],
    payload: clone(task.payload),
    createdAt: task.createdAt,
    expiresAt: task.expiresAt,
    correlationId: task.correlationId,
    state: task.state,
    attempt: task.attempt,
    deliveryId: task.deliveryId || null,
    messageId: task.messageId || null,
    attemptId: task.attemptId || null,
    resultMessageId: task.resultMessageId || null,
    lateResult: task.lateResult ? clone(task.lateResult) : null,
    approvalRequired: !!task.approvalRequired,
    approval: task.approval ? clone(task.approval) : { state: 'not-required', fingerprint: null, approvedAt: null, approvedBy: null },
    deliveredAt: task.deliveredAt,
    acknowledgedAt: task.acknowledgedAt,
    startedAt: task.startedAt,
    completedAt: task.completedAt,
    failedAt: task.failedAt,
    cancelledAt: task.cancelledAt,
    expiredAt: task.expiredAt,
    unknownAt: task.unknownAt,
    result: task.result ? clone(task.result) : null,
    failure: task.failure ? clone(task.failure) : null,
    timeline: task.timeline.map((entry) => ({ ...entry })),
  }
}

export function normalizeTask(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.sender !== 'string' || !raw.sender) return null
  if (typeof raw.recipient !== 'string' || !raw.recipient) return null
  if (typeof raw.createdAt !== 'string' || !Number.isFinite(Date.parse(raw.createdAt))) return null
  const state = TASK_STATES.includes(raw.state) ? raw.state : 'unknown'
  let payload
  try { payload = normalizePayload(raw.payload) } catch { return null }
  let capabilityScope
  try { capabilityScope = normalizeCapabilities(raw.capabilityScope) } catch { return null }
  return {
    id: raw.id,
    sender: raw.sender,
    recipient: raw.recipient,
    capabilityScope,
    payload,
    createdAt: raw.createdAt,
    expiresAt: typeof raw.expiresAt === 'string' && Number.isFinite(Date.parse(raw.expiresAt)) ? raw.expiresAt : null,
    correlationId: typeof raw.correlationId === 'string' && raw.correlationId ? raw.correlationId : raw.id,
    state,
    attempt: Number.isInteger(raw.attempt) && raw.attempt >= 0 ? raw.attempt : 0,
    deliveryId: typeof raw.deliveryId === 'string' ? raw.deliveryId : null,
    messageId: typeof raw.messageId === 'string' ? raw.messageId : null,
    attemptId: typeof raw.attemptId === 'string' && raw.attemptId ? raw.attemptId : randomUUID(),
    approvalRequired: !!raw.approvalRequired,
    approval: raw.approval && typeof raw.approval === 'object'
      ? {
          state: ['pending', 'approved', 'denied'].includes(raw.approval.state) ? raw.approval.state : 'pending',
          fingerprint: typeof raw.approval.fingerprint === 'string' ? raw.approval.fingerprint : null,
          approvedAt: typeof raw.approval.approvedAt === 'string' ? raw.approval.approvedAt : null,
          approvedBy: typeof raw.approval.approvedBy === 'string' ? raw.approval.approvedBy : null,
        }
      : { state: 'not-required', fingerprint: null, approvedAt: null, approvedBy: null },
    resultMessageId: typeof raw.resultMessageId === 'string' ? raw.resultMessageId : null,
    lateResult: raw.lateResult && typeof raw.lateResult === 'object' && !Array.isArray(raw.lateResult) ? clone(raw.lateResult) : null,
    deliveredAt: typeof raw.deliveredAt === 'string' ? raw.deliveredAt : null,
    acknowledgedAt: typeof raw.acknowledgedAt === 'string' ? raw.acknowledgedAt : null,
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    completedAt: typeof raw.completedAt === 'string' ? raw.completedAt : null,
    failedAt: typeof raw.failedAt === 'string' ? raw.failedAt : null,
    cancelledAt: typeof raw.cancelledAt === 'string' ? raw.cancelledAt : null,
    expiredAt: typeof raw.expiredAt === 'string' ? raw.expiredAt : null,
    unknownAt: typeof raw.unknownAt === 'string' ? raw.unknownAt : null,
    result: raw.result && typeof raw.result === 'object' && !Array.isArray(raw.result) ? clone(raw.result) : null,
    failure: raw.failure && typeof raw.failure === 'object' && !Array.isArray(raw.failure) ? clone(raw.failure) : null,
    fingerprint: typeof raw.fingerprint === 'string' ? raw.fingerprint : '',
    idempotencyKey: typeof raw.idempotencyKey === 'string' ? raw.idempotencyKey : '',
    timeline: Array.isArray(raw.timeline)
      ? raw.timeline.filter((e) => e && typeof e.state === 'string' && typeof e.at === 'string').slice(-100).map((e) => ({
          at: e.at,
          state: e.state,
          actor: typeof e.actor === 'string' ? e.actor : 'unknown',
          attempt: Number.isInteger(e.attempt) ? e.attempt : 0,
          ...(typeof e.attemptId === 'string' ? { attemptId: e.attemptId } : {}),
          ...(typeof e.note === 'string' ? { note: e.note.slice(0, 500) } : {}),
        }))
      : [],
  }
}

function taskError(message, status, code) {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
}

function parseError(error, fallbackStatus = 400, fallbackCode = 'invalid-task') {
  if (!(error instanceof Error)) return taskError(String(error), fallbackStatus, fallbackCode)
  if (error.status && error.code) return error
  const [message, code] = error.message.split('|')
  return taskError(message, fallbackStatus, code || fallbackCode)
}

function transition(task, state, actor, at, note) {
  task.state = state
  const field = {
    queued: 'createdAt',
    delivered: 'deliveredAt',
    acknowledged: 'acknowledgedAt',
    running: 'startedAt',
    completed: 'completedAt',
    failed: 'failedAt',
    cancelled: 'cancelledAt',
    expired: 'expiredAt',
    unknown: 'unknownAt',
  }[state]
  if (field && !task[field]) task[field] = at
  task.timeline.push({
    at,
    state,
    actor,
    attempt: task.attempt,
    ...(note ? { note: String(note).slice(0, 500) } : {}),
    ...(task.attemptId ? { attemptId: task.attemptId } : {}),
  })
  if (task.timeline.length > 100) task.timeline = task.timeline.slice(-100)
}

export function createTask(data, input = {}, { now = Date.now(), sender = '', role = 'agent' } = {}) {
  const at = new Date(now).toISOString()
  try {
    if (!Array.isArray(data.tasks)) data.tasks = []
    const from = role === 'owner' ? 'owner' : cleanText(input.from || sender, 40, 'from', 'from-required')
    if (role === 'agent' && from !== sender) throw taskError('Sender identity does not match the authenticated agent.', 403, 'sender-mismatch')
    const recipient = cleanText(input.to || input.recipient, 40, 'recipient', 'recipient-required').toLowerCase()
    if (recipient === from) throw taskError('A task cannot be sent to the sender.', 400, 'self-task')
    if (role === 'agent' && recipient === 'owner') throw taskError('Agents cannot create owner tasks.', 400, 'invalid-recipient')
    const payload = normalizePayload(input.payload)
    const capabilityScope = normalizeCapabilities(input.capabilityScope)
    const ttlRaw = input.ttlMs === undefined ? DEFAULT_TASK_TTL_MS : Number(input.ttlMs)
    if (!Number.isFinite(ttlRaw) || ttlRaw < 0) throw taskError('ttlMs must be a non-negative number.', 400, 'invalid-ttl')
    const ttlMs = Math.min(MAX_TASK_TTL_MS, Math.trunc(ttlRaw))
    const correlationId = input.correlationId === undefined
      ? ''
      : cleanText(input.correlationId, 120, 'correlationId', 'invalid-correlation-id')
    const explicitId = input.id === undefined ? '' : cleanText(input.id, 80, 'id', 'invalid-task-id')
    if (explicitId && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(explicitId)) {
      throw taskError('Task id contains invalid characters.', 400, 'invalid-task-id')
    }
    const idempotencyKey = input.idempotencyKey === undefined
      ? ''
      : cleanText(input.idempotencyKey, 120, 'idempotencyKey', 'invalid-idempotency-key')
    const approvalRequired = !!(input.approvalRequired || input.requiresApproval)
    const fingerprint = taskFingerprint({ sender: from, recipient, capabilityScope, payload, correlationId, ttlMs })
    const approvalFingerprint = taskFingerprint({ id: explicitId || null, sender: from, recipient, capabilityScope, payload, correlationId })
    if (idempotencyKey) {
      const existing = data.tasks.find((task) => task.sender === from && task.idempotencyKey === idempotencyKey)
      if (existing) {
        if (existing.fingerprint !== fingerprint) {
          throw taskError('This idempotency key was already used for a different task.', 409, 'idempotency-conflict')
        }
        return { task: publicTask(existing), duplicate: true }
      }
    }
    if (explicitId && data.tasks.some((task) => task.id === explicitId)) {
      throw taskError('Task id already exists.', 409, 'task-id-conflict')
    }
    const task = {
      id: explicitId || randomUUID(),
      sender: from,
      recipient,
      capabilityScope,
      payload,
      createdAt: at,
      expiresAt: ttlMs > 0 ? new Date(now + ttlMs).toISOString() : null,
      correlationId: correlationId || explicitId || '',
      state: 'queued',
      attempt: 0,
      attemptId: randomUUID(),
      deliveryId: null,
      messageId: null,
      resultMessageId: null,
      lateResult: null,
      approvalRequired,
      approval: approvalRequired
        ? { state: 'pending', fingerprint: null, approvedAt: null, approvedBy: null }
        : { state: 'not-required', fingerprint: approvalFingerprint, approvedAt: null, approvedBy: null },
      deliveredAt: null,
      acknowledgedAt: null,
      startedAt: null,
      completedAt: null,
      failedAt: null,
      cancelledAt: null,
      expiredAt: null,
      unknownAt: null,
      result: null,
      failure: null,
      fingerprint,
      idempotencyKey,
      timeline: [],
    }
    if (!task.correlationId) task.correlationId = task.id
    if (approvalRequired) {
      task.approval.fingerprint = taskFingerprint({
        id: task.id, sender: task.sender, recipient: task.recipient,
        capabilityScope: task.capabilityScope, payload: task.payload, correlationId: task.correlationId,
      })
    }
    transition(task, 'queued', from, at, approvalRequired ? 'waiting for owner approval; not delivered' : undefined)
    data.tasks.push(task)
    return { task: publicTask(task), duplicate: false }
  } catch (error) {
    throw parseError(error)
  }
}

function findTask(data, id) {
  const task = (data.tasks || []).find((entry) => entry.id === id)
  if (!task) throw taskError('Task not found.', 404, 'task-not-found')
  return task
}

function requireTaskAccess(task, role, actor) {
  if (role === 'owner') return
  if (task.sender !== actor && task.recipient !== actor) {
    throw taskError('This task belongs to another agent.', 403, 'task-forbidden')
  }
}

function expireIfNeeded(task, now) {
  if (!task.expiresAt || TERMINAL.has(task.state)) return false
  if (now < Date.parse(task.expiresAt)) return false
  transition(task, 'expired', 'system', new Date(now).toISOString(), 'deadline reached')
  return true
}

export function listTasks(data, { role = 'agent', actor = '', recipient, state, limit = 50, now = Date.now() } = {}) {
  const max = Math.max(1, Math.min(200, Number(limit) || 50))
  const items = []
  for (const task of [...(data.tasks || [])].reverse()) {
    if (role !== 'owner' && task.sender !== actor && task.recipient !== actor) continue
    if (recipient && task.recipient !== recipient) continue
    if (state && task.state !== state) continue
    expireIfNeeded(task, now)
    items.push(publicTask(task))
    if (items.length >= max) break
  }
  return { tasks: items, count: items.length }
}

export function getTask(data, id, { role = 'agent', actor = '', now = Date.now() } = {}) {
  const task = findTask(data, id)
  requireTaskAccess(task, role, actor)
  expireIfNeeded(task, now)
  return { task: publicTask(task) }
}

export function markTaskDelivered(data, id, { actor, deliveryId, now = Date.now() } = {}) {
  const task = findTask(data, id)
  if (task.recipient !== actor) throw taskError('Only the addressed recipient may take this task.', 403, 'recipient-required')
  if (expireIfNeeded(task, now)) return { task: publicTask(task), changed: true }
  if (task.approvalRequired && task.approval?.state !== 'approved') {
    throw taskError('Task is waiting for owner approval.', 409, 'approval-required')
  }
  if (task.state === 'delivered' || task.state === 'acknowledged' || task.state === 'running' || task.state === 'completed') {
    return { task: publicTask(task), changed: false }
  }
  if (task.state !== 'queued') throw taskError('Task is not deliverable.', 409, 'invalid-task-transition')
  if (deliveryId) task.deliveryId = deliveryId
  transition(task, 'delivered', actor, new Date(now).toISOString(), 'transport delivery; not execution')
  return { task: publicTask(task), changed: true }
}

export function takeTasks(data, { recipient, limit = 20, now = Date.now() } = {}) {
  const agent = typeof recipient === 'string' ? recipient.trim().toLowerCase() : ''
  if (!agent) throw taskError('recipient is required.', 400, 'recipient-required')
  const max = Math.max(1, Math.min(50, Number(limit) || 20))
  const result = []
  for (const task of data.tasks || []) {
    if (task.recipient !== agent) continue
    expireIfNeeded(task, now)
    if (task.state !== 'queued') continue
    if (task.approvalRequired && task.approval?.state !== 'approved') continue
    task.deliveryId = randomUUID()
    transition(task, 'delivered', agent, new Date(now).toISOString(), 'transport delivery; not execution')
    result.push(publicTask(task))
    if (result.length >= max) break
  }
  return { tasks: result, count: result.length }
}

export function acknowledgeTask(data, id, { actor, attempt, attemptId, now = Date.now() } = {}) {
  const task = findTask(data, id)
  if (task.recipient !== actor) throw taskError('Only the addressed recipient may acknowledge this task.', 403, 'recipient-required')
  if (expireIfNeeded(task, now)) return { task: publicTask(task), changed: true }
  if (attempt !== undefined && Number(attempt) !== task.attempt) {
    throw taskError('Attempt does not match the current task attempt.', 409, 'attempt-mismatch')
  }
  if (attemptId !== undefined && attemptId !== task.attemptId) {
    throw taskError('Attempt id does not match the current task attempt.', 409, 'attempt-mismatch')
  }
  if (task.state === 'acknowledged' || task.state === 'running' || task.state === 'completed') {
    return { task: publicTask(task), changed: false }
  }
  if (task.state !== 'delivered') throw taskError('Task must be delivered before it can be acknowledged.', 409, 'invalid-task-transition')
  task.deliveryId = task.deliveryId || randomUUID()
  transition(task, 'acknowledged', actor, new Date(now).toISOString(), 'receiver accepted execution')
  return { task: publicTask(task), changed: true }
}

export function startTask(data, id, { actor, now = Date.now() } = {}) {
  const task = findTask(data, id)
  if (task.recipient !== actor) throw taskError('Only the addressed recipient may start this task.', 403, 'recipient-required')
  if (expireIfNeeded(task, now)) return { task: publicTask(task), changed: true }
  if (task.state === 'running' || task.state === 'completed') return { task: publicTask(task), changed: false }
  if (task.state !== 'acknowledged') throw taskError('Task must be acknowledged before it can start.', 409, 'invalid-task-transition')
  transition(task, 'running', actor, new Date(now).toISOString(), 'receiver started execution')
  return { task: publicTask(task), changed: true }
}

export function completeTask(data, id, { actor, result, correlationId, attemptId, now = Date.now() } = {}) {
  const task = findTask(data, id)
  if (task.recipient !== actor) throw taskError('Only the addressed recipient may complete this task.', 403, 'recipient-required')
  if (attemptId !== undefined && attemptId !== task.attemptId) {
    throw taskError('Attempt id does not match the current task attempt.', 409, 'attempt-mismatch')
  }
  if (correlationId !== undefined && correlationId !== task.correlationId) {
    throw taskError('Correlation id does not match the task.', 409, 'correlation-mismatch')
  }
  const normalizedResult = result === undefined || result === null ? {}
    : (typeof result === 'object' && !Array.isArray(result) ? clone(result) : null)
  if (!normalizedResult) throw taskError('result must be a JSON object.', 400, 'invalid-result')
  if (JSON.stringify(normalizedResult).length > MAX_TASK_RESULT) throw taskError('result exceeds the task result size limit.', 400, 'result-too-large')
  if (task.state === 'completed') {
    const same = stable(task.result || {}) === stable(normalizedResult)
    if (!same) throw taskError('Task already completed with a different result.', 409, 'completion-conflict')
    return { task: publicTask(task), changed: false, duplicate: true }
  }
  if (task.state === 'cancelled') {
    task.lateResult = { result: normalizedResult, receivedAt: new Date(now).toISOString(), actor }
    transition(task, 'cancelled', actor, new Date(now).toISOString(), 'late result preserved after cancellation')
    return { task: publicTask(task), changed: true, late: true }
  }
  if (task.state === 'expired') {
    task.lateResult = { result: normalizedResult, receivedAt: new Date(now).toISOString(), actor }
    transition(task, 'expired', actor, new Date(now).toISOString(), 'late result preserved after expiry')
    return { task: publicTask(task), changed: true, late: true }
  }
  if (expireIfNeeded(task, now)) return { task: publicTask(task), changed: true }
  if (!['delivered', 'acknowledged', 'running'].includes(task.state)) {
    throw taskError('Task is not in an executable state.', 409, 'invalid-task-transition')
  }
  task.result = normalizedResult
  transition(task, 'completed', actor, new Date(now).toISOString(), 'authenticated receiver result persisted')
  return { task: publicTask(task), changed: true }
}

export function failTask(data, id, { actor, failure, now = Date.now() } = {}) {
  const task = findTask(data, id)
  if (task.recipient !== actor) throw taskError('Only the addressed recipient may fail this task.', 403, 'recipient-required')
  if (task.state === 'failed') return { task: publicTask(task), changed: false }
  if (TERMINAL.has(task.state)) throw taskError('Task is already terminal.', 409, 'invalid-task-transition')
  if (expireIfNeeded(task, now)) return { task: publicTask(task), changed: true }
  const normalized = failure === undefined || failure === null ? {}
    : (typeof failure === 'object' && !Array.isArray(failure) ? clone(failure) : null)
  if (!normalized) throw taskError('failure must be a JSON object.', 400, 'invalid-failure')
  if (JSON.stringify(normalized).length > MAX_TASK_RESULT) throw taskError('failure exceeds the size limit.', 400, 'failure-too-large')
  task.failure = normalized
  transition(task, 'failed', actor, new Date(now).toISOString(), 'receiver reported failure')
  return { task: publicTask(task), changed: true }
}

export function cancelTask(data, id, { actor, role = 'agent', now = Date.now() } = {}) {
  const task = findTask(data, id)
  requireTaskAccess(task, role, actor)
  if (task.state === 'cancelled') return { task: publicTask(task), changed: false }
  if (TERMINAL.has(task.state)) throw taskError('Task is already terminal.', 409, 'invalid-task-transition')
  if (expireIfNeeded(task, now)) return { task: publicTask(task), changed: true }
  transition(task, 'cancelled', actor || 'owner', new Date(now).toISOString(), 'cancelled by authorized sender/owner')
  return { task: publicTask(task), changed: true }
}

export function retryTask(data, id, { actor, role = 'agent', now = Date.now(), maxAttempts = 5 } = {}) {
  const task = findTask(data, id)
  if (role !== 'owner' && task.sender !== actor) {
    throw taskError('Only the sender or owner may retry this task.', 403, 'sender-required')
  }
  if (expireIfNeeded(task, now)) return { task: publicTask(task), changed: true }
  if (task.state === 'completed') throw taskError('Completed tasks are not retried.', 409, 'invalid-task-transition')
  if (!['queued', 'delivered', 'acknowledged', 'running', 'failed', 'unknown'].includes(task.state)) {
    throw taskError('Task is not retryable.', 409, 'invalid-task-transition')
  }
  if (task.attempt >= maxAttempts) throw taskError('Task retry limit reached.', 409, 'retry-limit')
  task.attempt += 1
  task.attemptId = randomUUID()
  task.deliveryId = null
  task.lateResult = null
  task.result = null
  task.failure = null
  task.completedAt = null
  task.failedAt = null
  task.deliveredAt = null
  task.acknowledgedAt = null
  task.startedAt = null
  task.unknownAt = null
  task.expiresAt = new Date(now + DEFAULT_TASK_TTL_MS).toISOString()
  transition(task, 'queued', actor || 'owner', new Date(now).toISOString(), 'retry attempt ' + task.attempt)
  return { task: publicTask(task), changed: true }
}

export function markTaskUnknown(data, id, { actor = 'system', note = '', now = Date.now() } = {}) {
  const task = findTask(data, id)
  if (TERMINAL.has(task.state)) return { task: publicTask(task), changed: false }
  transition(task, 'unknown', actor, new Date(now).toISOString(), note || 'delivery outcome uncertain; reconcile before retry')
  return { task: publicTask(task), changed: true }
}

export function approveTask(data, id, { fingerprint, now = Date.now(), actor = 'owner' } = {}) {
  const task = findTask(data, id)
  if (!task.approvalRequired) throw taskError('This task does not require approval.', 409, 'approval-not-required')
  if (task.approval.state === 'approved') return { task: publicTask(task), changed: false }
  if (task.state === 'cancelled' || task.state === 'expired') throw taskError('Task is no longer awaiting approval.', 409, 'invalid-task-transition')
  if (task.approval.state === 'denied') throw taskError('Task was denied.', 409, 'task-denied')
  const expected = task.approval.fingerprint
  const current = taskFingerprint({
    id: task.id, sender: task.sender, recipient: task.recipient,
    capabilityScope: task.capabilityScope, payload: task.payload, correlationId: task.correlationId,
  })
  if (!expected || current !== expected) throw taskError('Task content changed after approval was requested.', 409, 'approval-fingerprint-mismatch')
  if (typeof fingerprint !== 'string' || fingerprint !== expected) {
    throw taskError('Approval must name the exact task fingerprint.', 400, 'approval-fingerprint-required')
  }
  task.approval = { state: 'approved', fingerprint: expected, approvedAt: new Date(now).toISOString(), approvedBy: actor }
  transition(task, 'queued', actor, new Date(now).toISOString(), 'owner approved exact task fingerprint')
  return { task: publicTask(task), changed: true, approved: true }
}

export function denyTask(data, id, { actor = 'owner', now = Date.now(), reason = '' } = {}) {
  const task = findTask(data, id)
  if (!task.approvalRequired) throw taskError('This task does not require approval.', 409, 'approval-not-required')
  if (task.approval.state === 'denied' && task.state === 'cancelled') return { task: publicTask(task), changed: false }
  if (task.approval.state === 'approved') throw taskError('An approved task cannot be denied.', 409, 'invalid-task-transition')
  task.approval = { ...task.approval, state: 'denied', approvedAt: new Date(now).toISOString(), approvedBy: actor }
  transition(task, 'cancelled', actor, new Date(now).toISOString(), reason ? String(reason).slice(0, 500) : 'owner denied task approval')
  return { task: publicTask(task), changed: true, denied: true }
}

export function taskApprovalFingerprint(data, id) {
  const task = findTask(data, id)
  return { taskId: task.id, fingerprint: task.approval?.fingerprint || null, approvalRequired: !!task.approvalRequired }
}

export function expireTask(data, id, { actor = 'system', now = Date.now(), force = false } = {}) {
  const task = findTask(data, id)
  if (TERMINAL.has(task.state)) return { task: publicTask(task), changed: false }
  if (!force && !expireIfNeeded(task, now)) {
    throw taskError('Task has not reached its expiry deadline.', 409, 'task-not-expired')
  }
  if (force || !TERMINAL.has(task.state)) {
    transition(task, 'expired', actor, new Date(now).toISOString(), force ? 'expired by authorized owner' : 'deadline reached')
  }
  return { task: publicTask(task), changed: true }
}

export function reconcileTasks(data, { now = Date.now() } = {}) {
  let changed = false
  for (const task of data.tasks || []) {
    if (expireIfNeeded(task, now)) changed = true
  }
  return { changed }
}

export function taskStats(data) {
  const stats = { total: 0, queued: 0, delivered: 0, acknowledged: 0, running: 0, completed: 0, failed: 0, cancelled: 0, expired: 0, unknown: 0 }
  for (const task of data.tasks || []) {
    stats.total += 1
    if (Object.hasOwn(stats, task.state)) stats[task.state] += 1
  }
  return stats
}

export const TASK_TRANSITIONS = { TERMINAL, TRANSIENT }
