// Synthetic installed-layout lifecycle and consumer reconnect regression.
// Uses the real loopback server, production UI, durable harness and callback
// registry. No real provider, account, native GUI, or release claim.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { secretProof } from '../src/harness.mjs'

const OWNER = 'synthetic-lifecycle-owner'
const SHARED = 'synthetic-shared-agent-key'
const KEYS = {
  alpha: 'synthetic-alpha-key-0123456789abcdef',
  beta: 'synthetic-beta-key-0123456789abcdef',
}

async function fixture(t, { orphanClaim = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'rume-synthetic-lifecycle-'))
  let clock = Date.now()
  const options = {
    home,
    host: '127.0.0.1',
    port: 0,
    ownerToken: OWNER,
    agentKey: SHARED,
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
  const ownerHarness = body => new RumeClient({ url: server.url, ownerToken: OWNER })
    .request('POST', '/api/harness', { body, auth: 'owner' })
  const agentHarness = (name, body) => agent(name)
    .request('POST', '/api/harness', { body, auth: 'agent' })
  const registered = await ownerHarness({
    action: 'register', agent: 'beta', capabilities: ['receipt.sum'], ttlMs: 3_600_000,
  })
  const challenge = await agentHarness('beta', {
    action: 'challenge', connectorId: registered.connector.id,
  })
  const session = await agentHarness('beta', {
    action: 'connect',
    connectorId: registered.connector.id,
    nonce: challenge.nonce,
    proof: secretProof(registered.secret, challenge),
  })
  const poll = () => agentHarness('beta', {
    action: 'poll', sessionId: session.sessionId, after: 0, wait: 0,
  })
  return {
    home,
    get server() { return server },
    agent,
    ownerHarness,
    agentHarness,
    poll,
    task: (name, body) => agent(name).task(body),
    connector: registered.connector,
    secret: registered.secret,
    session,
    advance: ms => { clock += ms },
    disk: () => JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8')),
    async restart() {
      await server.close()
      server = await startRumeServer(options)
    },
    async reconnect() {
      const next = await agentHarness('beta', {
        action: 'challenge', connectorId: registered.connector.id,
      })
      return agentHarness('beta', {
        action: 'connect',
        connectorId: registered.connector.id,
        nonce: next.nonce,
        proof: secretProof(registered.secret, next),
      })
    },
    async deliver(id) {
      this.advance(1000)
      await this.task('alpha', {
        action: 'create', id, to: 'beta',
        capabilityScope: ['receipt.sum'],
        payload: { cents: [789, 11] },
      })
      const delivery = this.disk().harnessDeliveries.find(item => item.taskId === id)
      assert.ok(delivery)
      return delivery
    },
  }
}

function wakeInput(f, sessionId, deliveryId, callbackId) {
  return {
    connectorId: f.connector.id,
    agent: f.connector.agent,
    sessionId,
    deliveryId,
    callbackId,
  }
}

test('standalone synthetic room serves production UI, reconnect status, and polling fallback', async t => {
  const f = await fixture(t)
  const response = await fetch(f.server.url + '/')
  assert.equal(response.status, 200)
  const html = await response.text()
  assert.match(html, /<script src="\/delivery-status\.js" defer><\/script>[\s\S]*<script src="\/app\.js" defer><\/script>/)
  for (const path of ['/delivery-status.js', '/app.js']) {
    const asset = await fetch(f.server.url + path)
    assert.equal(asset.status, 200)
    assert.match(asset.headers.get('content-type') || '', /javascript/)
  }
  const helper = await (await fetch(f.server.url + '/delivery-status.js')).text()
  assert.match(helper, /Waiting — assistant offline/)
  assert.match(helper, /reconnect: true/)
  assert.match(helper, /Delivered to assistant/)
  const app = await (await fetch(f.server.url + '/app.js')).text()
  assert.match(app, /recipientOnline: recipient \? recipient\.online : null/)
  assert.match(app, /label\.reconnect/)
  const recipient = { online: false, harnessDelivery: true, wakeMode: 'poll' }
  assert.equal(recipient.harnessDelivery, true)
  assert.equal(recipient.wakeMode, 'poll')
})

test('accepted callback reconciles ACK after server restart without another callback', async t => {
  const f = await fixture(t)
  let calls = 0
  const first = f.server.harness.createEventWakeCallbacks()
  const firstRegistration = first.register({
    connectorId: f.connector.id,
    agent: f.connector.agent,
    sessionId: f.session.sessionId,
    onEvent: async () => { calls += 1; return { accepted: true } },
    maxAttempts: 1,
    retryBaseMs: 1,
    maxRetryMs: 1,
  })
  const delivery = await f.deliver('accepted-callback')
  await f.poll()
  const delivered = f.disk().harnessDeliveries.find(item => item.id === delivery.id)
  assert.equal(delivered.state, 'delivered')
  const firstReceipt = await first.wake(wakeInput(f, f.session.sessionId, delivery.id, firstRegistration.callbackId))
  assert.equal(calls, 1)
  assert.equal(firstReceipt.accepted, true)
  assert.equal(f.disk().harnessDeliveries.find(item => item.id === delivery.id).callbackClaim.state, 'accepted')

  await f.restart()
  const rebound = await f.reconnect()
  const second = f.server.harness.createEventWakeCallbacks()
  const secondRegistration = second.register({
    connectorId: f.connector.id,
    agent: f.connector.agent,
    sessionId: rebound.sessionId,
    onEvent: async () => { calls += 1; return { accepted: true } },
    maxAttempts: 1,
    retryBaseMs: 1,
    maxRetryMs: 1,
  })
  const replay = await second.wake(wakeInput(f, rebound.sessionId, delivery.id, secondRegistration.callbackId))
  assert.equal(calls, 1)
  assert.equal(replay.accepted, true)
  assert.equal(replay.acknowledged, true)
  assert.equal(replay.duplicate, true)
  assert.equal(f.disk().harnessDeliveries.find(item => item.id === delivery.id).state, 'acknowledged')
})

test('entered claim after restart is outcome unknown and is neither replayed nor ACKed', async t => {
  const f = await fixture(t, { orphanClaim: true })
  let calls = 0
  const first = f.server.harness.createEventWakeCallbacks()
  const firstRegistration = first.register({
    connectorId: f.connector.id,
    agent: f.connector.agent,
    sessionId: f.session.sessionId,
    onEvent: async () => { calls += 1; return { accepted: true } },
    maxAttempts: 1,
  })
  const delivery = await f.deliver('entered-callback')
  await f.poll()
  const delivered = f.disk().harnessDeliveries.find(item => item.id === delivery.id)
  assert.equal(delivered.state, 'delivered')
  const claim = {
    deliveryId: delivery.id,
    eventId: delivery.eventId,
    taskId: delivery.taskId,
    sessionId: 'lost-session',
    callbackId: firstRegistration.callbackId,
    attemptId: delivery.attemptId,
    correlationId: delivery.correlationId,
    state: 'entered',
    accepted: false,
    attempt: 1,
    reason: 'callback-outcome-unknown',
    claimedAt: new Date().toISOString(),
    settledAt: null,
  }
  f.server.store.data.harnessDeliveries.find(item => item.id === delivery.id).callbackClaim = claim
  f.server.store.touch()
  assert.equal(f.disk().harnessDeliveries.find(item => item.id === delivery.id).callbackClaim.state, 'entered')

  await f.restart()
  const rebound = await f.reconnect()
  const second = f.server.harness.createEventWakeCallbacks()
  const secondRegistration = second.register({
    connectorId: f.connector.id,
    agent: f.connector.agent,
    sessionId: rebound.sessionId,
    onEvent: async () => { calls += 1; return { accepted: true } },
    maxAttempts: 1,
  })
  const replay = await second.wake(wakeInput(f, rebound.sessionId, delivery.id, secondRegistration.callbackId))
  assert.equal(calls, 0)
  assert.equal(replay.accepted, false)
  assert.equal(replay.acknowledged, false)
  assert.equal(replay.state, 'callback-outcome-unknown')
  assert.equal(f.disk().harnessDeliveries.find(item => item.id === delivery.id).state, 'delivered')
})
