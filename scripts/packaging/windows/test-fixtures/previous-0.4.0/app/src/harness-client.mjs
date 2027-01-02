// Small zero-dependency client for the Rume harness connection contract.
// The owner hands the connector id and one-time secret to the harness through
// a protected credential store, never through chat. This client keeps both in
// memory only and emits events to the caller; it does not execute payloads.
import { createHmac } from 'node:crypto'

function proofFor(secret, challenge) {
  const canonical = [
    'RUME-HARNESS-v1',
    challenge.connectorId,
    challenge.nonce,
    String(challenge.expiresAt),
    challenge.agent,
  ].join('\n')
  const verifier = createHmac('sha256', 'rume-harness-secret-v1').update(String(secret)).digest('hex')
  return createHmac('sha256', verifier).update(canonical).digest('hex')
}

export class HarnessClient {
  constructor({ url, agentKey, connectorId, secret, fetchImpl = fetch, logger = () => {} } = {}) {
    if (!url || !agentKey || !connectorId || !secret) {
      throw new Error('HarnessClient needs url, agentKey, connectorId and secret.')
    }
    this.url = String(url).replace(/\/+$/, '')
    this.agentKey = agentKey
    this.connectorId = connectorId
    this.secret = secret
    this.fetchImpl = fetchImpl
    this.log = logger
    this.sessionId = ''
    this.cursor = 0
    this.closed = false
    this.heartbeatTimer = null
    this.seen = new Set()
  }

  async call(body) {
    const response = await this.fetchImpl(this.url + '/api/harness', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.agentKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    })
    const text = await response.text()
    let parsed = null
    try { parsed = text ? JSON.parse(text) : null } catch {}
    if (!response.ok) {
      const error = new Error(parsed?.error || `Harness request failed: ${response.status}`)
      error.status = response.status
      error.code = parsed?.code || ''
      throw error
    }
    return parsed
  }

  async connect() {
    const challenge = await this.call({ action: 'challenge', connectorId: this.connectorId })
    const session = await this.call({
      action: 'connect',
      connectorId: this.connectorId,
      nonce: challenge.nonce,
      proof: proofFor(this.secret, challenge),
    })
    this.sessionId = session.sessionId
    if (!this.cursor) this.cursor = Number(session.cursor) || 0
    return session
  }

  async heartbeat() {
    if (!this.sessionId) throw new Error('Connect first.')
    return this.call({ action: 'heartbeat', sessionId: this.sessionId })
  }

  startHeartbeat(seconds = 10) {
    this.stopHeartbeat()
    this.heartbeatTimer = setInterval(() => {
      this.heartbeat().catch(error => this.log(`heartbeat failed: ${error?.message || error}`))
    }, Math.max(1, seconds) * 1000)
    this.heartbeatTimer.unref?.()
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = null
  }

  async poll({ wait = 20, limit = 20 } = {}) {
    if (!this.sessionId) throw new Error('Connect first.')
    const response = await this.call({
      action: 'poll',
      sessionId: this.sessionId,
      after: this.cursor,
      wait,
      limit,
    })
    this.cursor = Number(response.cursor) || this.cursor
    return response.events || []
  }

  async ack(event) {
    const response = await this.call({
      action: 'ack',
      sessionId: this.sessionId,
      eventId: event.id,
      deliveryId: event.deliveryId,
      taskId: event.taskId,
      attemptId: event.attemptId,
      correlationId: event.correlationId,
    })
    this.seen.add(event.deliveryId)
    return response
  }

  async start(event) {
    return this.call({
      action: 'start',
      sessionId: this.sessionId,
      eventId: event.id,
      deliveryId: event.deliveryId,
      taskId: event.taskId,
      attemptId: event.attemptId,
      correlationId: event.correlationId,
    })
  }

  async complete(event, result, idempotencyKey) {
    return this.call({
      action: 'complete',
      sessionId: this.sessionId,
      eventId: event.id,
      deliveryId: event.deliveryId,
      taskId: event.taskId,
      attemptId: event.attemptId,
      correlationId: event.correlationId,
      idempotencyKey,
      result,
    })
  }

  async fail(event, failure, idempotencyKey) {
    return this.call({
      action: 'fail',
      sessionId: this.sessionId,
      eventId: event.id,
      deliveryId: event.deliveryId,
      taskId: event.taskId,
      attemptId: event.attemptId,
      correlationId: event.correlationId,
      idempotencyKey,
      failure,
    })
  }

  async runOnce({ wait = 20, onEvent } = {}) {
    if (typeof onEvent !== 'function') throw new Error('onEvent is required.')
    const events = await this.poll({ wait })
    for (const event of events) {
      if (this.seen.has(event.deliveryId)) continue
      const outcome = await onEvent(event, this)
      if (outcome === false) continue
      if (outcome && outcome.result !== undefined) {
        await this.complete(event, outcome.result, outcome.idempotencyKey || `result-${event.taskId}`)
      } else if (outcome && outcome.failure !== undefined) {
        await this.fail(event, outcome.failure, outcome.idempotencyKey || `failure-${event.taskId}`)
      }
    }
    return events
  }

  close() {
    this.closed = true
    this.stopHeartbeat()
  }
}

export function harnessSecretProof(secret, challenge) {
  return proofFor(secret, challenge)
}