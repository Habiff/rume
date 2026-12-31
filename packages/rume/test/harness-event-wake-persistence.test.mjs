// Durable callback claim persistence regressions.
// Synthetic store/callback only: this is not a real model-wake receipt.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEventWakeCallbacks } from '../src/harness-event-wake.mjs'

function persistenceScenario() {
  const delivery = {
    id: 'delivery-persist-failure', eventId: 'event-persist-failure',
    taskId: 'task-persist-failure', connectorId: 'connector-persist-failure',
    agent: 'beta', attemptId: 'attempt-persist-failure',
    correlationId: 'correlation-persist-failure', state: 'delivered',
    capabilityScope: ['receipt.sum'], payload: { cents: [1] },
  }
  let writes = 0
  let ackCalls = 0
  const store = {
    data: { harnessDeliveries: [delivery] },
    taskById: id => id === delivery.taskId ? { id } : null,
    touch() {
      writes += 1
      if (writes > 1) throw new Error('synthetic claim persistence outage')
    },
  }
  const harness = {
    callbackSession: ({ sessionId }) => ({
      sessionId,
      connector: {
        id: delivery.connectorId, agent: 'beta', capabilities: ['receipt.sum'],
      },
    }),
    deliveryForCallback({ deliveryId }) {
      if (deliveryId !== delivery.id) {
        throw Object.assign(new Error('missing'), { code: 'delivery-not-found' })
      }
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

test('accepted callback outcome is not ACKed when its claim cannot be persisted', async () => {
  const { delivery, store, harness, getAckCalls } = persistenceScenario()
  let callbackCalls = 0
  const callbacks = createEventWakeCallbacks({ harness, store })
  const registration = callbacks.register({
    connectorId: delivery.connectorId, agent: 'beta', sessionId: 'session-persist-failure',
    onEvent: async () => {
      callbackCalls += 1
      return { accepted: true }
    },
  })
  const receipt = await callbacks.wake({
    connectorId: delivery.connectorId, agent: 'beta', sessionId: 'session-persist-failure',
    deliveryId: delivery.id, callbackId: registration.callbackId,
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
