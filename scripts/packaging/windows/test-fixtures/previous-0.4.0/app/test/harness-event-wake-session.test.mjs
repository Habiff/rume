// Cross-session callback ownership regression: only the newest registered
// session on a connector can invoke or remove the callback, and replay after
// restart must not invoke a fresh callback.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { secretProof } from '../src/harness.mjs'

const OWNER = 'owner-event-wake-session-test'
const KEYS = {
  alpha: 'alpha-event-wake-session-key-0123456789',
  beta: 'beta-event-wake-session-key-0123456789',
}

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'rume-event-wake-session-'))
  let clock = Date.now()
  const options = {
    home,
    host: '127.0.0.1',
    port: 0,
    ownerToken: OWNER,
    agentKey: 'shared-event-wake-session-test-key',
    agentKeys: KEYS,
    taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
    now: () => clock,
    wake: false,
    updateCheck: false,
  }
  let server = await startRumeServer(options)
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const agent = name => new RumeClient({ url: server.url, agentKey: KEYS[name] })
  return {
    get server() { return server },
    agent,
    ownerHarness: body => new RumeClient({ url: server.url, ownerToken: OWNER })
      .request('POST', '/api/harness', { body, auth: 'owner' }),
    agentHarness: (name, body) => agent(name)
      .request('POST', '/api/harness', { body, auth: 'agent' }),
    task: (name, body) => agent(name).task(body),
    advance: ms => { clock += ms },
    disk: () => JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8')),
    async restart() {
      await server.close()
      server = await startRumeServer(options)
    },
  }
}

async function enroll(r, agentName = 'beta') {
  const registered = await r.ownerHarness({
    action: 'register', agent: agentName, capabilities: ['receipt.sum'], ttlMs: 3_600_000,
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

function wakeInput(enrolled, deliveryId, callbackId) {
  return {
    connectorId: enrolled.connector.id,
    agent: enrolled.connector.agent,
    sessionId: enrolled.session.sessionId,
    deliveryId,
    callbackId,
  }
}

test('callback registry is bound to the registering connector session', async t => {
  const r = await fixture(t)
  const enrolled = await enroll(r)
  const other = await reconnect(r, enrolled)
  assert.notEqual(other.session.sessionId, enrolled.session.sessionId)

  let calls = 0
  const callbacks = r.server.harness.createEventWakeCallbacks()
  const registration = callbacks.register({
    connectorId: enrolled.connector.id,
    agent: enrolled.connector.agent,
    sessionId: enrolled.session.sessionId,
    onEvent: async () => {
      calls += 1
      return { accepted: true }
    },
  })

  r.advance(1000)
  await r.task('alpha', {
    action: 'create',
    id: 'callback-cross-session',
    to: 'beta',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [789, 11] },
  })
  const delivery = r.disk().harnessDeliveries.find(item => item.taskId === 'callback-cross-session')
  assert.ok(delivery)

  await assert.rejects(
    callbacks.wake(wakeInput(other, delivery.id, registration.callbackId)),
    { code: 'callback-not-registered' },
  )
  assert.equal(calls, 0)
  assert.equal(
    r.disk().harnessDeliveries.find(item => item.taskId === 'callback-cross-session').state,
    delivery.state,
  )

  assert.equal(callbacks.remove({
    connectorId: other.connector.id,
    agent: other.connector.agent,
    sessionId: other.session.sessionId,
  }), false)

  const receipt = await callbacks.wake(wakeInput(enrolled, delivery.id, registration.callbackId))
  assert.equal(calls, 1)
  assert.equal(receipt.acknowledged, true)
  assert.equal(receipt.duplicate, false)
  assert.equal(
    r.disk().harnessDeliveries.find(item => item.taskId === 'callback-cross-session').state,
    'acknowledged',
  )

  await r.restart()
  const rebound = await reconnect(r, enrolled)
  let replayCalls = 0
  const replayCallbacks = r.server.harness.createEventWakeCallbacks()
  const replayRegistration = replayCallbacks.register({
    connectorId: rebound.connector.id,
    agent: rebound.connector.agent,
    sessionId: rebound.session.sessionId,
    onEvent: async () => {
      replayCalls += 1
      return { accepted: true }
    },
  })
  const replay = await replayCallbacks.wake(wakeInput(rebound, delivery.id, replayRegistration.callbackId))
  assert.equal(replayCalls, 0)
  assert.equal(replay.acknowledged, true)
  assert.equal(replay.duplicate, true)
  assert.equal(replay.state, 'acknowledged')
})

test('newest session replaces the connector callback and two sessions cannot both execute', async t => {
  const r = await fixture(t)
  const first = await enroll(r)
  const second = await reconnect(r, first)
  assert.notEqual(second.session.sessionId, first.session.sessionId)

  let firstCalls = 0
  let secondCalls = 0
  const callbacks = r.server.harness.createEventWakeCallbacks()
  const firstRegistration = callbacks.register({
    connectorId: first.connector.id,
    agent: first.connector.agent,
    sessionId: first.session.sessionId,
    onEvent: async () => {
      firstCalls += 1
      return { accepted: true }
    },
  })
  const secondRegistration = callbacks.register({
    connectorId: second.connector.id,
    agent: second.connector.agent,
    sessionId: second.session.sessionId,
    onEvent: async () => {
      secondCalls += 1
      return { accepted: true }
    },
  })
  assert.equal(callbacks.list().length, 1)

  r.advance(1000)
  await r.task('alpha', {
    action: 'create',
    id: 'callback-two-session-ownership',
    to: 'beta',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [789, 11] },
  })
  const delivery = r.disk().harnessDeliveries.find(item => item.taskId === 'callback-two-session-ownership')
  assert.ok(delivery)

  // The replaced session cannot wake or remove the active registration.
  await assert.rejects(
    callbacks.wake(wakeInput(first, delivery.id, firstRegistration.callbackId)),
    { code: 'callback-not-registered' },
  )
  assert.equal(callbacks.remove({
    connectorId: first.connector.id,
    agent: first.connector.agent,
    sessionId: first.session.sessionId,
  }), false)

  const [firstWake, secondWake] = await Promise.allSettled([
    callbacks.wake(wakeInput(first, delivery.id, firstRegistration.callbackId)),
    callbacks.wake(wakeInput(second, delivery.id, secondRegistration.callbackId)),
  ])
  assert.equal(firstWake.status, 'rejected')
  assert.equal(firstWake.reason.code, 'callback-not-registered')
  assert.equal(secondWake.status, 'fulfilled')
  assert.equal(secondWake.value.acknowledged, true)
  assert.equal(secondWake.value.duplicate, false)
  assert.equal(firstCalls, 0)
  assert.equal(secondCalls, 1)
  assert.equal(callbacks.list().length, 1)
})

test('in-flight old-session callback is serialized across replacement', async t => {
  const r = await fixture(t)
  const first = await enroll(r)
  const second = await reconnect(r, first)
  assert.notEqual(second.session.sessionId, first.session.sessionId)

  let firstCalls = 0
  let secondCalls = 0
  let releaseFirst
  let markEntered
  const entered = new Promise(resolve => { markEntered = resolve })
  const release = new Promise(resolve => { releaseFirst = resolve })
  const callbacks = r.server.harness.createEventWakeCallbacks()
  const firstRegistration = callbacks.register({
    connectorId: first.connector.id,
    agent: first.connector.agent,
    sessionId: first.session.sessionId,
    onEvent: async () => {
      firstCalls += 1
      markEntered()
      await release
      return { accepted: true }
    },
  })
  r.advance(1000)
  await r.task('alpha', {
    action: 'create',
    id: 'callback-inflight-replacement',
    to: 'beta',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [789, 11] },
  })
  const delivery = r.disk().harnessDeliveries.find(
    item => item.taskId === 'callback-inflight-replacement',
  )
  assert.ok(delivery)

  const firstWake = callbacks.wake(wakeInput(first, delivery.id, firstRegistration.callbackId))
  await entered
  const secondRegistration = callbacks.register({
    connectorId: second.connector.id,
    agent: second.connector.agent,
    sessionId: second.session.sessionId,
    onEvent: async () => {
      secondCalls += 1
      return { accepted: true }
    },
  })
  const secondWake = callbacks.wake(wakeInput(second, delivery.id, secondRegistration.callbackId))
  releaseFirst()

  const [firstReceipt, secondReceipt] = await Promise.all([firstWake, secondWake])
  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 0)
  assert.equal(firstReceipt.acknowledged, true)
  assert.equal(secondReceipt.acknowledged, true)
  assert.equal(callbacks.list().length, 1)
})
