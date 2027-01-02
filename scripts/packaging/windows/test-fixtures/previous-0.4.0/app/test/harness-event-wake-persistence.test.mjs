// Durable callback claim persistence regressions.
// Synthetic store/callback only: this is not a real model-wake receipt.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEventWakeCallbacks } from '../src/harness-event-wake.mjs'

function scenario({ persistenceFailure = false, orphanedClaim = false } = {}) {
  const suffix = orphanedClaim ? 'orphan' : 'persist'
  const delivery = {
    id: `delivery-${suffix}`, eventId: `event-${suffix}`,
    taskId: `task-${suffix}`, connectorId: `connector-${suffix}`,
    agent: 'beta', attemptId: `attempt-${suffix}`,
    correlationId: `correlation-${suffix}`, state: 'delivered',
    capabilityScope: ['receipt.sum'], payload: { cents: [1] },
  }
  if (orphanedClaim) {
    delivery.callbackClaim = {
      deliveryId: delivery.id, eventId: delivery.eventId, taskId: delivery.taskId,
      sessionId: 'lost-session', callbackId: 'lost-callback', attemptId: delivery.attemptId,
      correlationId: delivery.correlationId, state: 'entered', accepted: false,
      attempt: 1, reason: null, claimedAt: new Date().toISOString(), settledAt: null,
    }
  }
  let writes = 0
  let ackCalls = 0
  const store = {
    data: { harnessDeliveries: [delivery] },
    taskById: id => id === delivery.taskId ? { id } : null,
    touch() {
      writes += 1
      if (persistenceFailure && writes > 2) throw new Error('synthetic claim persistence outage')
    },
  }
  const harness = {
    callbackSession: ({ sessionId }) => ({
      sessionId,
      connector: { id: delivery.connectorId, agent: 'beta', capabilities: ['receipt.sum'] },
    }),
    deliveryForCallback({ deliveryId }) {
      if (deliveryId !== delivery.id) throw Object.assign(new Error('missing'), { code: 'delivery-not-found' })
      return { ...delivery, capabilityScope: [...delivery.capabilityScope] }
    },
    async ack() {
      ackCalls += 1
      delivery.state = 'acknowledged'
      return { state: 'acknowledged', acknowledged: true }
    },
  }
  return { delivery, store, harness, getAckCalls: () => ackCalls }
}

function registerAndWake(callbacks, delivery, onEvent, callbackId) {
  const registration = callbacks.register({
    connectorId: delivery.connectorId, agent: 'beta', sessionId: 'current-session', onEvent,
  })
  return callbacks.wake({
    connectorId: delivery.connectorId, agent: 'beta', sessionId: 'current-session',
    deliveryId: delivery.id, callbackId: callbackId || registration.callbackId,
  })
}

test('accepted callback outcome is not ACKed when its claim cannot be persisted', async () => {
  const { delivery, store, harness, getAckCalls } = scenario({ persistenceFailure: true })
  let callbackCalls = 0
  const callbacks = createEventWakeCallbacks({ harness, store })
  const receipt = await registerAndWake(callbacks, delivery, async () => {
    callbackCalls += 1
    return { accepted: true }
  })
  assert.equal(callbackCalls, 1)
  assert.equal(receipt.accepted, false)
  assert.equal(receipt.acknowledged, false)
  assert.equal(receipt.state, 'callback-outcome-unknown')
  assert.equal(receipt.reason, 'callback-claim-persistence-failed')
  assert.equal(getAckCalls(), 0)
  assert.equal(delivery.state, 'delivered')
  assert.equal(delivery.callbackClaim.state, 'entered')
  assert.equal(delivery.callbackClaim.accepted, false)
  assert.equal(delivery.callbackClaim.reason, 'callback-claim-persistence-failed')
})

test('orphaned entered claim is unknown and is neither re-entered nor ACKed after reconnect', async () => {
  const { delivery, store, harness, getAckCalls } = scenario({ orphanedClaim: true })
  let callbackCalls = 0
  const callbacks = createEventWakeCallbacks({ harness, store })
  const receipt = await registerAndWake(callbacks, delivery, async () => {
    callbackCalls += 1
    return { accepted: true }
  })
  assert.equal(callbackCalls, 0)
  assert.equal(getAckCalls(), 0)
  assert.equal(receipt.accepted, false)
  assert.equal(receipt.acknowledged, false)
  assert.equal(receipt.state, 'callback-outcome-unknown')
  assert.equal(receipt.reason, 'callback-outcome-unknown')
  assert.equal(delivery.state, 'delivered')
  assert.equal(delivery.callbackClaim.state, 'entered')
})

test('successful durable settlement ACKs and reconnect does not invoke caller again', async () => {
  const { delivery, store, harness, getAckCalls } = scenario()
  let callbackCalls = 0
  const callbacks = createEventWakeCallbacks({ harness, store })
  const receipt = await registerAndWake(callbacks, delivery, async () => {
    callbackCalls += 1
    return { accepted: true }
  })
  assert.equal(callbackCalls, 1)
  assert.equal(receipt.accepted, true)
  assert.equal(receipt.acknowledged, true)
  assert.equal(getAckCalls(), 1)
  assert.equal(delivery.state, 'acknowledged')
  assert.equal(delivery.callbackClaim.state, 'accepted')
  const replacement = createEventWakeCallbacks({ harness, store })
  const replay = await registerAndWake(replacement, delivery, async () => {
    callbackCalls += 1
    return { accepted: true }
  })
  assert.equal(callbackCalls, 1)
  assert.equal(getAckCalls(), 1)
  assert.equal(replay.acknowledged, true)
  assert.equal(replay.duplicate, true)
})

test('malformed persisted claim fails closed before caller code or ACK', async () => {
  const { delivery, store, harness, getAckCalls } = scenario({ orphanedClaim: true })
  delivery.callbackClaim = { malformed: true }
  let callbackCalls = 0
  const callbacks = createEventWakeCallbacks({ harness, store })
  await assert.rejects(registerAndWake(callbacks, delivery, async () => {
    callbackCalls += 1
    return { accepted: true }
  }), error => error.code === 'callback-claim-invalid')
  assert.equal(callbackCalls, 0)
  assert.equal(getAckCalls(), 0)
  assert.deepEqual(delivery.callbackClaim, { malformed: true })
})

test('invalid settlement after persistence fails closed and retains entered claim', async () => {
  const { delivery, store, harness, getAckCalls } = scenario()
  let writes = 0
  store.touch = () => {
    writes += 1
    if (writes > 2) delivery.callbackClaim = { malformed: true }
  }
  let callbackCalls = 0
  const callbacks = createEventWakeCallbacks({ harness, store })
  const receipt = await registerAndWake(callbacks, delivery, async () => {
    callbackCalls += 1
    return { accepted: true }
  })
  assert.equal(callbackCalls, 1)
  assert.equal(getAckCalls(), 0)
  assert.equal(receipt.acknowledged, false)
  assert.equal(receipt.state, 'callback-outcome-unknown')
  assert.equal(delivery.callbackClaim.state, 'entered')
  assert.equal(delivery.callbackClaim.reason, 'callback-claim-persistence-failed')
})
