// Opt-in in-process event-wake adapter: synthetic identities and loopback only.
// No listener, URL callback, provider, credential file or external harness.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { CALLBACK_BOUNDARY_PROOF, secretProof } from '../src/harness.mjs'
import { createCallbackAdapter } from '../src/harness-callback-adapter.mjs'

const OWNER = 'owner-event-wake-test'
const KEYS = {
  alpha: 'alpha-event-wake-key-0123456789abcdef',
  beta: 'beta-event-wake-key-0123456789abcdef',
  gamma: 'gamma-event-wake-key-0123456789abcdef',
}
const CREATE = {
  action: 'create',
  to: 'beta',
  capabilityScope: ['receipt.sum'],
  payload: { cents: [789, 11] },
}
const deliveryFor = (r, taskId) => r.disk().harnessDeliveries.find(delivery => delivery.taskId === taskId)

async function fixture(t, options = {}) {
  const home = mkdtempSync(join(tmpdir(), 'rume-event-wake-'))
  let clock = Date.now()
  let server = await startRumeServer({
    home,
    host: '127.0.0.1',
    port: 0,
    ownerToken: OWNER,
    agentKey: 'shared-event-wake-test-key',
    agentKeys: KEYS,
    taskScopes: {
      alpha: ['receipt.sum'],
      beta: ['receipt.sum', 'review'],
      gamma: ['receipt.sum'],
    },
    now: () => clock,
    wake: false,
    updateCheck: false,
    ...options,
  })
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const agent = name => new RumeClient({ url: server.url, agentKey: KEYS[name] })
  const ownerHarness = body => new RumeClient({ url: server.url, ownerToken: OWNER })
    .request('POST', '/api/harness', { body, auth: 'owner' })
  const agentHarness = (name, body) => agent(name)
    .request('POST', '/api/harness', { body, auth: 'agent' })
  return {
    get server() { return server },
    get home() { return home },
    agent,
    ownerHarness,
    agentHarness,
    task: (name, body) => agent(name).task(body),
    advance: ms => { clock += ms },
    disk: () => JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8')),
    async restart() {
      await server.close()
      server = await startRumeServer({
        home,
        host: '127.0.0.1',
        port: 0,
        ownerToken: OWNER,
        agentKey: 'shared-event-wake-test-key',
        agentKeys: KEYS,
        taskScopes: {
          alpha: ['receipt.sum'],
          beta: ['receipt.sum', 'review'],
          gamma: ['receipt.sum'],
        },
        now: () => clock,
        wake: false,
        updateCheck: false,
        ...options,
      })
    },
  }
}

async function enroll(r, agentName = 'beta', capabilities = ['receipt.sum']) {
  const registered = await r.ownerHarness({
    action: 'register', agent: agentName, capabilities, ttlMs: 3_600_000,
  })
  const challenge = await r.agentHarness(agentName, {
    action: 'challenge', connectorId: registered.connector.id,
  })
  const session = await r.agentHarness(agentName, {
    action: 'connect',
    connectorId: registered.connector.id,
    nonce: challenge.nonce,
    proof: secretProof(registered.secret, challenge),
  })
  return { connector: registered.connector, secret: registered.secret, session }
}

async function reconnect(r, enrolled) {
  const challenge = await r.agentHarness(enrolled.connector.agent, {
    action: 'challenge', connectorId: enrolled.connector.id,
  })
  const session = await r.agentHarness(enrolled.connector.agent, {
    action: 'connect',
    connectorId: enrolled.connector.id,
    nonce: challenge.nonce,
    proof: secretProof(enrolled.secret, challenge),
  })
  return { ...enrolled, session }
}

async function createCallback(r, enrollResult, onEvent, extra = {}) {
  return r.server.harness.createEventWakeCallbacks().register({
    connectorId: enrollResult.connector.id,
    agent: enrollResult.connector.agent,
    sessionId: enrollResult.session.sessionId,
    onEvent,
    ...extra,
  })
}

function wakeInput(enrolled, deliveryId, callbackId) {
  return {
    connectorId: enrolled.connector.id,
    agent: enrolled.connector.agent,
    sessionId: enrolled.session.sessionId,
    deliveryId,
    callbackId,
  }
}

async function createTask(r, id, extra = {}) {
  return r.task('alpha', { ...CREATE, id, ...extra })
}

test('event wake is opt-in, authenticated, capability-bounded and durably acknowledged', async t => {
  const r = await fixture(t)
  const enrolled = await enroll(r)
  const seen = []
  const callbacks = r.server.harness.createEventWakeCallbacks()
  const registration = await createCallback(r, enrolled, async event => {
    seen.push(event)
    return { accepted: true }
  })
  assert.equal(registration.proof, CALLBACK_BOUNDARY_PROOF)
  assert.equal(r.server.harness.publicState().eventWake, CALLBACK_BOUNDARY_PROOF)
  assert.equal(registration.proof.listener, false)
  assert.equal(registration.proof.outboundNetwork, false)
  assert.equal(registration.proof.providerCalls, false)
  assert.equal(registration.proof.credentialAccess, false)
  assert.deepEqual(callbacks.list().map(item => item.callbackId), [registration.callbackId])

  assert.throws(
    () => callbacks.register({
      connectorId: enrolled.connector.id,
      agent: 'beta',
      sessionId: enrolled.session.sessionId,
      capabilities: ['review'],
      onEvent: () => {},
    }),
    { code: 'capability-forbidden' },
  )
  assert.throws(
    () => callbacks.register({
      connectorId: enrolled.connector.id,
      agent: 'alpha',
      sessionId: enrolled.session.sessionId,
      onEvent: () => {},
    }),
    { code: 'session-invalid' },
  )
  const alpha = await enroll(r, 'alpha', ['receipt.sum'])
  assert.throws(
    () => callbacks.register({
      connectorId: alpha.connector.id,
      agent: 'beta',
      sessionId: alpha.session.sessionId,
      onEvent: () => {},
    }),
    { code: 'session-invalid' },
  )
  assert.throws(
    () => callbacks.register({
      connectorId: enrolled.connector.id,
      agent: 'beta',
      sessionId: enrolled.session.sessionId,
      capabilities: [],
      onEvent: () => {},
    }),
    { code: 'invalid-capabilities' },
  )
  assert.throws(
    () => callbacks.register({
      connectorId: enrolled.connector.id,
      agent: 'beta',
      sessionId: 'not-a-session',
      onEvent: () => {},
    }),
    { code: 'session-invalid' },
  )
  assert.throws(
    () => callbacks.register({
      connectorId: '00000000-0000-0000-0000-000000000000',
      agent: 'beta',
      sessionId: enrolled.session.sessionId,
      onEvent: () => {},
    }),
    { code: 'connector-mismatch' },
  )
  await assert.rejects(
    callbacks.wake({ connectorId: enrolled.connector.id, agent: 'beta', sessionId: enrolled.session.sessionId, deliveryId: 'missing' }),
    { code: 'delivery-not-found' },
  )

  r.advance(1000)
  const created = await createTask(r, 'callback-task-1')
  assert.equal(created.wake.wakeable, true)
  assert.equal(created.wake.transport, 'event')
  const delivery = deliveryFor(r, 'callback-task-1')
  assert.ok(delivery)
  const receipt = await callbacks.wake(wakeInput(enrolled, delivery.id, registration.callbackId))
  assert.equal(receipt.accepted, true)
  assert.equal(receipt.acknowledged, true)
  assert.equal(receipt.duplicate, false)
  assert.equal(receipt.state, 'acknowledged')
  assert.equal(receipt.idempotencyKey, delivery.id)
  assert.equal(receipt.attemptId, created.task.attemptId)
  assert.equal(receipt.correlationId, created.task.correlationId)
  assert.match(receipt.sha256, /^[0-9a-f]{64}$/)
  assert.equal(seen.length, 1)
  assert.equal(seen[0].taskId, 'callback-task-1')
  assert.deepEqual(seen[0].payload, { cents: [789, 11] })
  assert.equal(seen[0].capabilityScope[0], 'receipt.sum')
  assert.equal(seen[0].idempotencyKey, delivery.id)

  const task = (await r.task('alpha', { action: 'get', id: 'callback-task-1' })).task
  assert.equal(task.state, 'acknowledged')
  const stored = deliveryFor(r, 'callback-task-1')
  assert.equal(stored.state, 'acknowledged')
  assert.ok(stored.acknowledgedAt)
  assert.equal(r.disk().harnessDeliveries.length, 1)

  const replay = await callbacks.wake(wakeInput(enrolled, delivery.id, registration.callbackId))
  assert.equal(replay.acknowledged, true)
  assert.equal(replay.duplicate, true)
  assert.equal(seen.length, 1, 'acknowledged replay must not invoke the callback again')
  assert.equal((await r.task('alpha', { action: 'get', id: 'callback-task-1' })).task.state, 'acknowledged')

  await r.restart()
  const rebound = await reconnect(r, enrolled)
  const replayRegistration = await createCallback(r, rebound, async () => {
    seen.push('after-restart')
    return { accepted: true }
  })
  const afterRestart = await r.server.harness.eventWake(
    wakeInput(rebound, delivery.id, replayRegistration.callbackId),
  )
  assert.equal(afterRestart.acknowledged, true)
  assert.equal(afterRestart.duplicate, true)
  assert.equal(afterRestart.state, 'acknowledged')
  assert.equal(seen.length, 1, 'restart replay must not invoke a new callback')
  assert.equal(r.disk().harnessDeliveries.length, 1)

  const started = await r.agentHarness('beta', {
    action: 'start',
    sessionId: rebound.session.sessionId,
    eventId: delivery.eventId,
    deliveryId: delivery.id,
    taskId: delivery.taskId,
    attemptId: delivery.attemptId,
    correlationId: delivery.correlationId,
  })
  assert.equal(started.state, 'running')
  const completed = await r.agentHarness('beta', {
    action: 'complete',
    sessionId: rebound.session.sessionId,
    eventId: delivery.eventId,
    deliveryId: delivery.id,
    taskId: delivery.taskId,
    attemptId: delivery.attemptId,
    correlationId: delivery.correlationId,
    idempotencyKey: 'callback-result-1',
    result: { totalCents: 800 },
  })
  assert.equal(completed.state, 'completed')
  await assert.rejects(
    r.server.harness.eventWake(wakeInput(rebound, delivery.id, replayRegistration.callbackId)),
    { code: 'invalid-task-transition' },
  )
})

test('event wake retries only unacknowledged delivery and never replays a callback after durable ACK', async t => {
  const r = await fixture(t)
  const enrolled = await enroll(r)
  let calls = 0
  const callbacks = r.server.harness.createEventWakeCallbacks()
  await createCallback(r, enrolled, async () => {
    calls += 1
    if (calls < 3) throw Object.assign(new Error('synthetic transient'), { code: 'synthetic-transient' })
    return { accepted: true }
  }, { maxAttempts: 3, retryBaseMs: 5, maxRetryMs: 5 })
  r.advance(1000)
  await createTask(r, 'callback-retry')
  const delivery = deliveryFor(r, 'callback-retry')
  const receipt = await callbacks.wake({
    connectorId: enrolled.connector.id,
    agent: 'beta',
    sessionId: enrolled.session.sessionId,
    deliveryId: delivery.id,
  })
  assert.equal(calls, 3)
  assert.equal(receipt.acknowledged, true)
  assert.equal(receipt.attempt, 3)
  assert.equal(receipt.duplicate, false)
  assert.equal(r.disk().harnessDeliveries[0].state, 'acknowledged')

  const replay = await callbacks.wake({
    connectorId: enrolled.connector.id,
    agent: 'beta',
    sessionId: enrolled.session.sessionId,
    deliveryId: delivery.id,
  })
  assert.equal(calls, 3)
  assert.equal(replay.duplicate, true)
  assert.equal(replay.acknowledged, true)
})

test('synchronous callback re-entry cannot execute the same delivery twice', async () => {
  const delivery = {
    id: 'delivery-reentry',
    eventId: 'event-reentry',
    taskId: 'task-reentry',
    connectorId: 'connector-reentry',
    agent: 'beta',
    attemptId: 'attempt-reentry',
    correlationId: 'correlation-reentry',
    state: 'delivered',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [1] },
  }
  let callbackCalls = 0
  let reentrant = null
  let adapter
  adapter = createCallbackAdapter({
    connectorId: 'connector-reentry',
    agent: 'beta',
    sessionId: 'session-reentry',
    capabilities: ['receipt.sum'],
    onEvent: async event => {
      callbackCalls += 1
      if (!reentrant) {
        reentrant = adapter.wake(delivery, {
          ack: async () => ({ state: 'acknowledged', changed: true, duplicate: false }),
        })
      }
      return { accepted: true }
    },
    deliveryLookup: id => id === delivery.id ? { ...delivery } : null,
    maxAttempts: 2,
    retryBaseMs: 1,
    maxRetryMs: 1,
    sleepImpl: async () => {},
  })
  const first = await adapter.wake(delivery, {
    ack: async () => ({ state: 'acknowledged', changed: true, duplicate: false }),
  })
  const nested = await reentrant
  assert.equal(callbackCalls, 1)
  assert.deepEqual(nested, first)
  assert.equal(first.acknowledged, true)
})

test('callback rejection leaves durable work untouched and wrong recipient is denied', async t => {
  const r = await fixture(t)
  const beta = await enroll(r, 'beta', ['receipt.sum'])
  const gamma = await enroll(r, 'gamma', ['receipt.sum'])
  let calls = 0
  const callbacks = r.server.harness.createEventWakeCallbacks()
  await createCallback(r, beta, async () => {
    calls += 1
    return { accepted: false, reason: 'synthetic-refused' }
  })
  await createCallback(r, gamma, async () => { calls += 1 })
  r.advance(1000)
  await createTask(r, 'callback-rejected')
  const delivery = deliveryFor(r, 'callback-rejected')
  const rejected = await callbacks.wake({
    connectorId: beta.connector.id,
    agent: 'beta',
    sessionId: beta.session.sessionId,
    deliveryId: delivery.id,
  })
  assert.equal(rejected.state, 'rejected')
  assert.equal(rejected.accepted, false)
  assert.equal(rejected.acknowledged, false)
  assert.equal(rejected.reason, 'synthetic-refused')
  assert.equal(calls, 1)
  assert.equal((await r.task('alpha', { action: 'get', id: 'callback-rejected' })).task.state, 'queued')
  assert.equal(deliveryFor(r, 'callback-rejected').state, 'queued')

  await assert.rejects(
    callbacks.wake({
      connectorId: gamma.connector.id,
      agent: 'gamma',
      sessionId: gamma.session.sessionId,
      deliveryId: delivery.id,
    }),
    { code: 'delivery-not-found' },
  )
  assert.equal(calls, 1)
  await assert.rejects(
    callbacks.wake({
      connectorId: beta.connector.id,
      agent: 'beta',
      sessionId: beta.session.sessionId,
      deliveryId: delivery.id,
      callbackId: '00000000-0000-0000-0000-000000000000',
    }),
    { code: 'callback-id-mismatch' },
  )
})

test('callback ACK retry survives transient ACK failure without duplicate callback execution', async () => {
  const delivery = {
    id: 'delivery-ack-retry',
    eventId: 'event-ack-retry',
    taskId: 'task-ack-retry',
    connectorId: 'connector-ack-retry',
    agent: 'beta',
    attemptId: 'attempt-ack-retry',
    correlationId: 'correlation-ack-retry',
    state: 'delivered',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [1] },
  }
  let callbackCalls = 0
  let ackCalls = 0
  const sleeps = []
  const adapter = createCallbackAdapter({
    connectorId: 'connector-ack-retry',
    agent: 'beta',
    sessionId: 'session-ack-retry',
    capabilities: ['receipt.sum'],
    onEvent: async () => { callbackCalls += 1; return { accepted: true } },
    deliveryLookup: id => id === delivery.id ? { ...delivery } : null,
    maxAttempts: 2,
    retryBaseMs: 7,
    maxRetryMs: 7,
    sleepImpl: async ms => { sleeps.push(ms) },
  })
  const [first, concurrent] = await Promise.all([
    adapter.wake(delivery, {
      ack: async () => {
        ackCalls += 1
        if (ackCalls === 1) throw Object.assign(new Error('synthetic ack outage'), { code: 'synthetic-ack-outage' })
        return { state: 'acknowledged', changed: true, duplicate: false }
      },
    }),
    adapter.wake(delivery, {
      ack: async () => {
        ackCalls += 1
        return { state: 'acknowledged', changed: true, duplicate: false }
      },
    }),
  ])
  assert.deepEqual(first, concurrent)
  const receipt = first
  assert.equal(callbackCalls, 1)
  assert.equal(ackCalls, 2)
  assert.deepEqual(sleeps, [7])
  assert.equal(receipt.acknowledged, true)
  assert.equal(receipt.duplicate, false)
})

test('capability narrowing after registration blocks wake before callback', async t => {
  const r = await fixture(t)
  const enrolled = await enroll(r, 'beta', ['receipt.sum', 'review'])
  let calls = 0
  const callbacks = r.server.harness.createEventWakeCallbacks()
  await createCallback(r, enrolled, async () => { calls += 1 })
  r.advance(1000)
  await createTask(r, 'callback-narrowed')
  const delivery = deliveryFor(r, 'callback-narrowed')
  assert.ok(delivery)
  await r.ownerHarness({
    action: 'capabilities',
    connectorId: enrolled.connector.id,
    capabilities: ['review'],
  })
  await assert.rejects(
    callbacks.wake({
      connectorId: enrolled.connector.id,
      agent: 'beta',
      sessionId: enrolled.session.sessionId,
      deliveryId: delivery.id,
    }),
    { code: 'capability-forbidden' },
  )
  assert.equal(calls, 0)
  assert.equal(deliveryFor(r, 'callback-narrowed').state, 'queued')
})

test('pause blocks callback wake without invoking the callback', async t => {
  const r = await fixture(t)
  const enrolled = await enroll(r)
  let calls = 0
  const callbacks = r.server.harness.createEventWakeCallbacks()
  await createCallback(r, enrolled, async () => { calls += 1 })
  r.advance(1000)
  await createTask(r, 'callback-paused')
  const delivery = deliveryFor(r, 'callback-paused')
  await r.ownerHarness({ action: 'pause', connectorId: enrolled.connector.id })
  await assert.rejects(
    callbacks.wake({
      connectorId: enrolled.connector.id,
      agent: 'beta',
      sessionId: enrolled.session.sessionId,
      deliveryId: delivery.id,
    }),
    { code: 'connector-paused' },
  )
  assert.equal(calls, 0)
})

test('standalone adapter rejects replayed or mismatched durable deliveries without callback side effects', async () => {
  const deliveries = [{
    id: 'delivery-1',
    eventId: 'event-1',
    taskId: 'task-1',
    connectorId: 'connector-1',
    agent: 'beta',
    attemptId: 'attempt-1',
    correlationId: 'correlation-1',
    state: 'acknowledged',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [1] },
  }]
  let calls = 0
  const adapter = createCallbackAdapter({
    connectorId: 'connector-1',
    agent: 'beta',
    sessionId: 'session-1',
    capabilities: ['receipt.sum'],
    onEvent: () => { calls += 1 },
    deliveryLookup: id => deliveries.find(delivery => delivery.id === id) || null,
  })
  const replay = await adapter.wake(deliveries[0], { ack: async () => ({ state: 'acknowledged' }) })
  assert.equal(calls, 0)
  assert.equal(replay.acknowledged, true)
  assert.equal(replay.duplicate, true)
  await assert.rejects(
    adapter.wake({ ...deliveries[0], agent: 'alpha' }, { ack: async () => ({ state: 'acknowledged' }) }),
    { code: 'recipient-mismatch' },
  )
  await assert.rejects(
    adapter.wake({ ...deliveries[0], correlationId: 'wrong' }, { ack: async () => ({ state: 'acknowledged' }) }),
    { code: 'correlation-mismatch' },
  )
  assert.equal(calls, 0)
})