// Regression coverage for callback entry, durable ACK and restart behavior.
// Uses the public registry with an in-memory durable store.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createEventWakeCallbacks } from '../src/harness-event-wake.mjs'

function scenario({ failAckS1 = true } = {}) {
  const delivery = {
    id: 'delivery-residual', eventId: 'event-residual', taskId: 'task-residual',
    connectorId: 'connector-residual', agent: 'beta', attemptId: 'attempt-residual',
    correlationId: 'correlation-residual', state: 'delivered',
    capabilityScope: ['receipt.sum'], payload: { cents: [1] },
  }
  const sessions = {
    s1: { sessionId: 's1', connector: { id: 'connector-residual', agent: 'beta', capabilities: ['receipt.sum'] } },
    s2: { sessionId: 's2', connector: { id: 'connector-residual', agent: 'beta', capabilities: ['receipt.sum'] } },
  }
  const ackCalls = { s1: 0, s2: 0 }
  const store = {
    data: { harnessDeliveries: [delivery] },
    taskById: id => id === delivery.taskId ? { id } : null,
    touch() {},
  }
  const harness = {
    callbackSession({ sessionId }) {
      const session = sessions[sessionId]
      if (!session) throw Object.assign(new Error('no session'), { code: 'session-invalid' })
      return session
    },
    deliveryForCallback({ deliveryId }) {
      if (deliveryId !== delivery.id) {
        throw Object.assign(new Error('missing'), { code: 'delivery-not-found' })
      }
      return { ...delivery, capabilityScope: [...delivery.capabilityScope] }
    },
    async ack({ sessionId }) {
      ackCalls[sessionId] += 1
      if (sessionId === 's1' && failAckS1) {
        throw Object.assign(new Error('synthetic ACK outage'), { code: 'synthetic-ack-outage' })
      }
      delivery.state = 'acknowledged'
      return { state: 'acknowledged', changed: true, duplicate: false, acknowledged: true }
    },
  }
  return { delivery, store, harness, ackCalls }
}

function input(sessionId, callbackId) {
  return {
    connectorId: 'connector-residual', agent: 'beta', sessionId,
    deliveryId: 'delivery-residual', callbackId,
  }
}

test('ACK failure after old callback never invokes the replacement callback', async () => {
  const { delivery, store, harness, ackCalls } = scenario()
  let firstCalls = 0
  let secondCalls = 0
  const firstRegistry = createEventWakeCallbacks({ harness, store })
  const first = firstRegistry.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's1',
    onEvent: async () => { firstCalls += 1; return { accepted: true } },
    maxAttempts: 1,
    retryBaseMs: 1,
    maxRetryMs: 1,
  })
  const firstReceipt = await firstRegistry.wake(input('s1', first.callbackId))
  assert.equal(firstCalls, 1)
  assert.equal(firstReceipt.acknowledged, false)
  assert.equal(firstReceipt.state, 'ack-unconfirmed')
  assert.equal(ackCalls.s1, 1)
  assert.equal(delivery.callbackClaim.state, 'accepted')
  assert.equal(delivery.callbackClaim.callbackId, first.callbackId)

  const secondRegistry = createEventWakeCallbacks({ harness, store })
  const second = secondRegistry.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's2',
    onEvent: async () => { secondCalls += 1; return { accepted: true } },
    maxAttempts: 1,
    retryBaseMs: 1,
    maxRetryMs: 1,
  })
  const secondReceipt = await secondRegistry.wake(input('s2', second.callbackId))
  assert.equal(secondCalls, 0)
  assert.equal(secondReceipt.acknowledged, true)
  assert.equal(secondReceipt.duplicate, true)
  assert.equal(ackCalls.s2, 1)
  assert.equal(delivery.state, 'acknowledged')
})

test('close retains in-flight serialization until the callback settles', async () => {
  const { delivery, store, harness } = scenario({ failAckS1: false })
  let firstCalls = 0
  let secondCalls = 0
  let releaseFirst
  let markEntered
  const entered = new Promise(resolve => { markEntered = resolve })
  const release = new Promise(resolve => { releaseFirst = resolve })
  const callbacks = createEventWakeCallbacks({ harness, store })
  const first = callbacks.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's1',
    onEvent: async () => {
      firstCalls += 1
      markEntered()
      await release
      return { accepted: true }
    },
    maxAttempts: 1,
  })
  const firstWake = callbacks.wake(input('s1', first.callbackId))
  await entered
  callbacks.close()
  const second = callbacks.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's2',
    onEvent: async () => { secondCalls += 1; return { accepted: true } },
    maxAttempts: 1,
  })
  let secondSettled = false
  const secondWake = callbacks.wake(input('s2', second.callbackId)).then(receipt => {
    secondSettled = true
    return receipt
  })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(secondSettled, false)
  releaseFirst()
  const [firstReceipt, secondReceipt] = await Promise.all([firstWake, secondWake])
  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 0)
  assert.equal(firstReceipt.acknowledged, true)
  assert.equal(secondReceipt.acknowledged, true)
  assert.equal(secondReceipt.duplicate, true)
  assert.equal(delivery.state, 'acknowledged')
})

test('close/replacement across a fresh registry cannot duplicate caller code', async () => {
  const { delivery, store, harness } = scenario({ failAckS1: false })
  let firstCalls = 0
  let secondCalls = 0
  let releaseFirst
  let markEntered
  const entered = new Promise(resolve => { markEntered = resolve })
  const release = new Promise(resolve => { releaseFirst = resolve })
  const firstRegistry = createEventWakeCallbacks({ harness, store })
  const first = firstRegistry.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's1',
    onEvent: async () => {
      firstCalls += 1
      markEntered()
      await release
      return { accepted: true }
    },
    maxAttempts: 1,
  })
  const firstWake = firstRegistry.wake(input('s1', first.callbackId))
  await entered
  firstRegistry.close()

  const secondRegistry = createEventWakeCallbacks({ harness, store })
  const second = secondRegistry.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's2',
    onEvent: async () => { secondCalls += 1; return { accepted: true } },
    maxAttempts: 1,
  })
  let secondSettled = false
  const secondWake = secondRegistry.wake(input('s2', second.callbackId)).then(receipt => {
    secondSettled = true
    return receipt
  })
  await new Promise(resolve => setTimeout(resolve, 25))
  assert.equal(secondSettled, false)
  releaseFirst()
  const [firstReceipt, secondReceipt] = await Promise.all([firstWake, secondWake])
  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 0)
  assert.equal(secondReceipt.acknowledged, true)
  assert.equal(secondReceipt.duplicate, true)
  assert.equal(firstReceipt.acknowledged, true)
  assert.equal(delivery.state, 'acknowledged')
})

test('a durable callback claim blocks a fresh registry without re-invoking caller code', async () => {
  const { delivery, store, harness, ackCalls } = scenario()
  let firstCalls = 0
  let secondCalls = 0
  const firstRegistry = createEventWakeCallbacks({ harness, store })
  const first = firstRegistry.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's1',
    onEvent: async () => { firstCalls += 1; return { accepted: true } },
    maxAttempts: 1,
  })
  const firstReceipt = await firstRegistry.wake(input('s1', first.callbackId))
  assert.equal(firstCalls, 1)
  assert.equal(firstReceipt.acknowledged, false)
  assert.ok(delivery.callbackClaim)
  assert.equal(delivery.callbackClaim.state, 'accepted')

  // Model a process restart: a new registry sees the same durable delivery.
  delivery.state = 'delivered'
  const secondRegistry = createEventWakeCallbacks({ harness, store })
  const second = secondRegistry.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's2',
    onEvent: async () => { secondCalls += 1; return { accepted: true } },
    maxAttempts: 1,
  })
  const secondReceipt = await secondRegistry.wake(input('s2', second.callbackId))
  assert.equal(secondCalls, 0)
  assert.equal(secondReceipt.acknowledged, true)
  assert.equal(ackCalls.s2, 1)
  assert.equal(delivery.state, 'acknowledged')
})

test('an unresolved callback claim after restart is not ACKed or invoked again', async () => {
  const { delivery, store, harness, ackCalls } = scenario()
  let replacementCalls = 0
  delivery.callbackClaim = {
    deliveryId: 'delivery-residual', eventId: 'event-residual', taskId: 'task-residual',
    sessionId: 'lost-session', callbackId: 'lost-callback', attemptId: 'attempt-residual',
    correlationId: 'correlation-residual', state: 'entered', accepted: false,
    attempt: 1, reason: 'callback-outcome-unknown',
    claimedAt: new Date().toISOString(), settledAt: null,
  }
  const callbacks = createEventWakeCallbacks({ harness, store })
  const registration = callbacks.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's2',
    onEvent: async () => { replacementCalls += 1; return { accepted: true } },
  })
  const receipt = await callbacks.wake(input('s2', registration.callbackId))
  assert.equal(replacementCalls, 0)
  assert.equal(ackCalls.s2, 0)
  assert.equal(receipt.acknowledged, false)
  assert.equal(receipt.state, 'callback-outcome-unknown')
  assert.equal(delivery.state, 'delivered')
})

test('claim write failure fails closed before invoking caller code', async () => {
  const { delivery, store, harness } = scenario()
  let calls = 0
  store.touch = () => { throw new Error('synthetic disk failure') }
  const callbacks = createEventWakeCallbacks({ harness, store })
  const registration = callbacks.register({
    connectorId: 'connector-residual', agent: 'beta', sessionId: 's1',
    onEvent: async () => { calls += 1; return { accepted: true } },
  })
  await assert.rejects(
    callbacks.wake(input('s1', registration.callbackId)),
    { code: 'callback-claim-failed' },
  )
  assert.equal(calls, 0)
  assert.equal(delivery.state, 'delivered')
})
