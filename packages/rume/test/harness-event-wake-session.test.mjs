// Cross-session callback ownership regression: session B must not invoke or
// remove session A's callback on the same connector, and replay after restart
// must not invoke a fresh callback.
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
    callbacks.wake({
      connectorId: other.connector.id,
      agent: other.connector.agent,
      sessionId: other.session.sessionId,
      deliveryId: delivery.id,
      callbackId: registration.callbackId,
    }),
    { code: 'callback-not-registered' },
  )
  assert.equal(calls, 0)
  assert.equal(
    r.disk().harnessDeliveries.find(item => item.taskId === 'callback-cross-session').state,
    delivery.state,
  )

  // Another session cannot remove the owning session's callback.
  assert.equal(callbacks.remove({
    connectorId: other.connector.id,
    agent: other.connector.agent,
    sessionId: other.session.sessionId,
  }), false)

  const receipt = await callbacks.wake({
    connectorId: enrolled.connector.id,
    agent: enrolled.connector.agent,
    sessionId: enrolled.session.sessionId,
    deliveryId: delivery.id,
    callbackId: registration.callbackId,
  })
  assert.equal(calls, 1)
  assert.equal(receipt.acknowledged, true)
  assert.equal(receipt.duplicate, false)
  assert.equal(
    r.disk().harnessDeliveries.find(item => item.taskId === 'callback-cross-session').state,
    'acknowledged',
  )

  // A fresh callback after restart must not execute for an acknowledged delivery.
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
  const replay = await replayCallbacks.wake({
    connectorId: rebound.connector.id,
    agent: rebound.connector.agent,
    sessionId: rebound.session.sessionId,
    deliveryId: delivery.id,
    callbackId: replayRegistration.callbackId,
  })
  assert.equal(replayCalls, 0)
  assert.equal(replay.acknowledged, true)
  assert.equal(replay.duplicate, true)
  assert.equal(replay.state, 'acknowledged')
})
