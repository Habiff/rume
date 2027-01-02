// Universal harness contract: synthetic identities and loopback only.
// Proves connector enrollment, authenticated event delivery, distinct ACK /
// execution / result, replay protection, pause/revoke, reconnect and restart.
// It does not call a model or an external agent.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { secretProof } from '../src/harness.mjs'
import { TOOL_DEFINITIONS } from '../src/mcp.mjs'

const OWNER = 'owner-harness-contract-test'
const KEYS = {
  alpha: 'alpha-harness-key-0123456789abcdef',
  beta: 'beta-harness-key-0123456789abcdef',
  gamma: 'gamma-harness-key-0123456789abcdef',
}
const CREATE = {
  action: 'create',
  to: 'beta',
  capabilityScope: ['receipt.sum'],
  payload: { cents: [789, 11] },
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

async function waitFor(fn, timeoutMs = 5000, label = 'condition') {
  const started = Date.now()
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${label}`)
    await sleep(20)
  }
}

async function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-contract-'))
  let clock = Date.now()
  let server
  const start = async () => {
    server = await startRumeServer({
      home,
      host: '127.0.0.1',
      port: 0,
      ownerToken: OWNER,
      agentKey: 'shared-harness-test-key',
      agentKeys: KEYS,
      taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum', 'review'] },
      now: () => clock,
      wake: false,
      updateCheck: false,
    })
  }
  const stop = async () => { await server?.close() }
  await start()
  t.after(async () => {
    await stop()
    rmSync(home, { recursive: true, force: true })
  })
  const agent = name => new RumeClient({ url: server.url, agentKey: KEYS[name] })
  const ownerHarness = body => new RumeClient({ url: server.url, ownerToken: OWNER }).request('POST', '/api/harness', { body, auth: 'owner' })
  const agentHarness = (name, body) => agent(name).request('POST', '/api/harness', { body, auth: 'agent' })
  const task = (name, body) => agent(name).task(body)
  return {
    home,
    start,
    stop,
    get owner() { return new RumeClient({ url: server.url, ownerToken: OWNER }) },
    agent,
    ownerHarness,
    agentHarness,
    task,
    get server() { return server },
    advance: ms => { clock += ms },
    disk: () => JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8')),
  }
}

async function enroll(r, capabilities = ['receipt.sum']) {
  const registered = await r.ownerHarness({ action: 'register', agent: 'beta', capabilities, ttlMs: 3_600_000 })
  const connector = registered.connector
  const secret = registered.secret
  const challenge = await r.agentHarness('beta', { action: 'challenge', connectorId: connector.id })
  const proof = secretProof(secret, challenge)
  const session = await r.agentHarness('beta', {
    action: 'connect',
    connectorId: connector.id,
    nonce: challenge.nonce,
    proof,
  })
  return { connector, secret, session }
}

async function createTask(r, id, extra = {}) {
  return r.task('alpha', { ...CREATE, id, ...extra })
}

async function receive(r, session, after = 0) {
  const response = await r.agentHarness('beta', {
    action: 'poll',
    sessionId: session.sessionId,
    after,
    wait: 0,
    limit: 20,
  })
  assert.equal(response.count, 1)
  return response.events[0]
}

async function finish(r, session, event, result = { totalCents: 800 }) {
  await r.agentHarness('beta', {
    action: 'ack',
    sessionId: session.sessionId,
    eventId: event.id,
    deliveryId: event.deliveryId,
    taskId: event.taskId,
    attemptId: event.attemptId,
    correlationId: event.correlationId,
  })
  await r.agentHarness('beta', {
    action: 'start',
    sessionId: session.sessionId,
    eventId: event.id,
    deliveryId: event.deliveryId,
    taskId: event.taskId,
    attemptId: event.attemptId,
    correlationId: event.correlationId,
  })
  return r.agentHarness('beta', {
    action: 'complete',
    sessionId: session.sessionId,
    eventId: event.id,
    deliveryId: event.deliveryId,
    taskId: event.taskId,
    attemptId: event.attemptId,
    correlationId: event.correlationId,
    idempotencyKey: `result-${event.taskId}`,
    result,
  })
}

test('enrollment binds one agent, capabilities and expiring connector secret', async t => {
  const r = await fixture(t)
  const registered = await r.ownerHarness({ action: 'register', agent: 'beta', capabilities: ['receipt.sum'] })
  assert.equal(registered.connector.agent, 'beta')
  assert.deepEqual(registered.connector.capabilities, ['receipt.sum'])
  assert.equal(registered.connector.secret, undefined)
  assert.equal(typeof registered.secret, 'string')
  await assert.rejects(
    r.ownerHarness({ action: 'register', agent: 'beta', capabilities: ['review'] }),
    { code: 'connector-exists' },
  )
  await assert.rejects(
    r.ownerHarness({ action: 'register', agent: 'gamma', capabilities: ['review'] }),
    { code: 'capability-forbidden' },
  )
  const challenge = await r.agentHarness('beta', { action: 'challenge', connectorId: registered.connector.id })
  await assert.rejects(
    r.agentHarness('beta', { action: 'connect', connectorId: registered.connector.id, nonce: challenge.nonce, proof: 'bad' }),
    { code: 'proof-invalid' },
  )
  const proof = secretProof(registered.secret, challenge)
  const replayChallenge = await r.agentHarness('beta', { action: 'challenge', connectorId: registered.connector.id })
  const session = await r.agentHarness('beta', {
    action: 'connect', connectorId: registered.connector.id, nonce: replayChallenge.nonce,
    proof: secretProof(registered.secret, replayChallenge),
  })
  assert.equal(session.agent, 'beta')
  assert.deepEqual(session.capabilities, ['receipt.sum'])
  assert.ok(session.sessionId)
  await assert.rejects(
    r.agentHarness('beta', { action: 'connect', connectorId: registered.connector.id, nonce: replayChallenge.nonce,
      proof: secretProof(registered.secret, replayChallenge) }),
    { code: 'challenge-invalid' },
  )
  const agents = await r.agentHarness('beta', { action: 'challenge', connectorId: registered.connector.id })
  await assert.rejects(
    r.agentHarness('alpha', { action: 'challenge', connectorId: registered.connector.id }),
    { code: 'agent-key-mismatch' },
  )
  assert.ok(agents.nonce)
})

test('event delivery is real, ACK is distinct, and result is correlated once', async t => {
  const r = await fixture(t)
  const { connector, session } = await enroll(r)
  r.advance(1000)
  const created = await createTask(r, 'task-event-1')
  assert.deepEqual(created.wake, { wakeable: true, transport: 'event', reason: null, fallback: null })
  const event = await receive(r, session)
  assert.equal(event.taskId, 'task-event-1')
  assert.equal(event.attemptId, created.task.attemptId)
  assert.equal(event.correlationId, created.task.correlationId)
  assert.deepEqual(event.payload, { cents: [789, 11] })
  assert.equal((await r.task('alpha', { action: 'get', id: event.taskId })).task.state, 'queued')
  const acked = await r.agentHarness('beta', {
    action: 'ack', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
  })
  assert.equal(acked.state, 'acknowledged')
  assert.equal((await r.task('alpha', { action: 'get', id: event.taskId })).task.state, 'acknowledged')
  const started = await r.agentHarness('beta', {
    action: 'start', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
  })
  assert.equal(started.state, 'running')
  const completed = await r.agentHarness('beta', {
    action: 'complete', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    idempotencyKey: 'result-task-event-1', result: { totalCents: 800 },
  })
  assert.equal(completed.state, 'completed')
  assert.deepEqual(completed.result, { totalCents: 800 })
  const duplicate = await r.agentHarness('beta', {
    action: 'complete', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    idempotencyKey: 'result-task-event-1', result: { totalCents: 800 },
  })
  assert.equal(duplicate.duplicate, true)
  await assert.rejects(r.agentHarness('beta', {
    action: 'complete', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    idempotencyKey: 'different', result: { totalCents: 800 },
  }), { code: 'idempotency-conflict' })
  const final = (await r.task('alpha', { action: 'get', id: event.taskId })).task
  assert.deepEqual(final.result, { totalCents: 800 })
  assert.equal(final.state, 'completed')
  assert.equal(r.disk().harnessDeliveries.find(item => item.eventId === event.id).state, 'completed')
  assert.equal(r.disk().harnessConnectors[0].secret, undefined)
  assert.ok(!JSON.stringify(r.disk().harnessConnectors).includes(connector.secret))
  assert.ok(r.disk().harnessConnectors[0].secretVerifier)
  assert.equal(r.disk().harnessEvents.length, 1)
  assert.equal(r.disk().harnessDeliveries.length, 1)
})

test('offline task is durable and arrives once on reconnect', async t => {
  const r = await fixture(t)
  const { connector, session } = await enroll(r)
  r.advance(31_000)
  await r.ownerHarness({ action: 'pause', connectorId: connector.id })
  const created = await createTask(r, 'offline-task')
  assert.equal(created.wake.wakeable, false)
  await r.ownerHarness({ action: 'resume', connectorId: connector.id })
  const rotated = await r.ownerHarness({ action: 'rotate', connectorId: connector.id })
  const challenge = await r.agentHarness('beta', { action: 'challenge', connectorId: connector.id })
  const reconnect = await r.agentHarness('beta', {
    action: 'connect',
    connectorId: connector.id,
    nonce: challenge.nonce,
    proof: secretProof(rotated.secret, challenge),
  })
  assert.equal(reconnect.agent, 'beta')
  const event = await receive(r, reconnect)
  assert.equal(event.taskId, 'offline-task')
  assert.equal(r.disk().harnessDeliveries.filter(item => item.taskId === 'offline-task').length, 1)
  const again = await r.agentHarness('beta', { action: 'poll', sessionId: reconnect.sessionId, after: event.seq })
  assert.equal(again.count, 0)
  assert.equal(session.agent, 'beta')
})

test('pause and revoke block new work but preserve in-flight execution/result', async t => {
  const r = await fixture(t)
  const { connector, session } = await enroll(r)
  r.advance(1000)
  await createTask(r, 'pause-in-flight')
  const event = await receive(r, session)
  await r.agentHarness('beta', {
    action: 'ack', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
  })
  await r.agentHarness('beta', {
    action: 'start', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
  })
  await r.ownerHarness({ action: 'pause', connectorId: connector.id })
  const later = await createTask(r, 'pause-new-task')
  assert.equal(later.wake.wakeable, false)
  await assert.rejects(r.agentHarness('beta', {
    action: 'poll', sessionId: session.sessionId, after: 0,
  }), { code: 'connector-paused' })
  const completed = await r.agentHarness('beta', {
    action: 'complete', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    idempotencyKey: 'pause-result', result: { totalCents: 800 },
  })
  assert.equal(completed.state, 'completed')
  await r.ownerHarness({ action: 'revoke', connectorId: connector.id, reason: 'owner test' })
  const state = await r.owner.state()
  assert.equal(state.harness.connectors[0].state, 'revoked')
  assert.equal(state.harness.connectors[0].revokeReason, 'owner test')
  assert.equal(state.harness.connectors[0].secret, undefined)
})

test('reconnect/restart resumes cursor without duplicate task or result', async t => {
  const r = await fixture(t)
  const { connector, session } = await enroll(r)
  r.advance(1000)
  await createTask(r, 'restart-task')
  const event = await receive(r, session)
  await finish(r, session, event)
  await r.stop()
  await r.start()
  const rotated = await r.ownerHarness({ action: 'rotate', connectorId: connector.id })
  const challenge = await r.agentHarness('beta', { action: 'challenge', connectorId: connector.id })
  const reconnect = await r.agentHarness('beta', {
    action: 'connect',
    connectorId: connector.id,
    nonce: challenge.nonce,
    proof: secretProof(rotated.secret, challenge),
  })
  const replay = await r.agentHarness('beta', {
    action: 'poll', sessionId: reconnect.sessionId, after: event.seq,
  })
  assert.equal(replay.count, 0)
  assert.equal(r.disk().harnessEvents.length, 1)
  assert.equal(r.disk().harnessDeliveries.length, 1)
  assert.equal(r.disk().tasks.filter(task => task.id === 'restart-task').length, 1)
  assert.deepEqual(r.disk().tasks.find(task => task.id === 'restart-task').result, { totalCents: 800 })
  await r.ownerHarness({ action: 'revoke', connectorId: connector.id, reason: 'restart test' })
  const state = await r.owner.state()
  assert.equal(state.harness.connectors[0].state, 'revoked')
  assert.equal(state.harness.connectors[0].secret, undefined)
  await assert.rejects(r.agentHarness('beta', {
    action: 'poll', sessionId: reconnect.sessionId, after: event.seq,
  }), { code: 'connector-paused' })
})

test('expired and stale sessions cannot start new work; old result stays idempotent', async t => {
  const r = await fixture(t)
  const { connector, session } = await enroll(r)
  r.advance(1000)
  await createTask(r, 'late-task')
  const event = await receive(r, session)
  await r.agentHarness('beta', {
    action: 'ack', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
  })
  await r.advance(16 * 60 * 1000)
  await assert.rejects(r.agentHarness('beta', {
    action: 'start', sessionId: session.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
  }), { code: 'session-expired' })
  const rotated = await r.ownerHarness({ action: 'rotate', connectorId: connector.id })
  const challenge = await r.agentHarness('beta', { action: 'challenge', connectorId: connector.id })
  const reconnect = await r.agentHarness('beta', {
    action: 'connect',
    connectorId: connector.id,
    nonce: challenge.nonce,
    proof: secretProof(rotated.secret, challenge),
  })
  await r.agentHarness('beta', {
    action: 'start', sessionId: reconnect.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
  })
  const first = await r.agentHarness('beta', {
    action: 'complete', sessionId: reconnect.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    idempotencyKey: 'late-result', result: { totalCents: 800 },
  })
  const again = await r.agentHarness('beta', {
    action: 'complete', sessionId: reconnect.sessionId, eventId: event.id, deliveryId: event.deliveryId,
    taskId: event.taskId, attemptId: event.attemptId, correlationId: event.correlationId,
    idempotencyKey: 'late-result', result: { totalCents: 800 },
  })
  assert.equal(first.state, 'completed')
  assert.equal(again.duplicate, true)
})

test('all MCP tools require agent auth and rume_harness requires a bound agent key', async t => {
  const r = await fixture(t)
  const file = join(r.home, 'rume-data.json')
  const before = readFileSync(file, 'utf8')
  for (const { name } of TOOL_DEFINITIONS) {
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: {} },
    })
    for (const [label, token] of [
      ['missing', ''],
      ['invalid', 'not-a-rume-key'],
      ['owner', OWNER],
    ]) {
      const response = await fetch(r.server.url + '/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body,
      })
      assert.equal(response.status, 401, `${name} ${label}`)
      assert.equal(readFileSync(file, 'utf8'), before, `${name} ${label} no mutation`)
    }
  }
  // A shared key can use ordinary tools with an explicit agent, but harness
  // actions must still be rejected because no per-agent key was proved.
  const sharedWho = await fetch(r.server.url + '/mcp?agent=beta', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer shared-harness-test-key',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'rume_whoami', arguments: {} },
    }),
  })
  assert.equal(sharedWho.status, 200)
  assert.equal((await sharedWho.json()).result.isError, undefined)
  // Legitimate shared-key whoami intentionally registers beta via remote MCP.
  // Snapshot only after that allowed registration; the denied harness action
  // below must not mutate this post-registration state.
  const afterWhoami = readFileSync(file, 'utf8')
  assert.notEqual(afterWhoami, before)
  assert.equal(JSON.parse(afterWhoami).agents.beta.client, 'remote-mcp')
  const beforeDenied = readFileSync(file, 'utf8')
  assert.equal(beforeDenied, afterWhoami)
  const shared = await fetch(r.server.url + '/mcp?agent=beta', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer shared-harness-test-key',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'rume_harness', arguments: { action: 'challenge' } },
    }),
  })
  assert.equal(shared.status, 200)
  const payload = await shared.json()
  assert.equal(payload.result.isError, true)
  assert.match(payload.result.content[0].text, /agent key/i)
  const afterDenied = readFileSync(file, 'utf8')
  assert.equal(afterDenied, beforeDenied)
})

test('malformed connector records fail closed without losing original data', async t => {
  const r = await fixture(t)
  await enroll(r)
  const file = join(r.home, 'rume-data.json')
  const original = readFileSync(file, 'utf8')
  const damaged = JSON.parse(original)
  damaged.harnessConnectors[0].secretVerifier = ''
  const serialized = JSON.stringify(damaged)
  const { writeFileSync } = await import('node:fs')
  writeFileSync(file, serialized)
  await r.stop()
  await assert.rejects(r.start(), error => {
    assert.match(error.message, /Invalid Rume data/)
    assert.match(error.cause?.message || '', /Invalid harness connector record/)
    return true
  })
  assert.equal(readFileSync(file, 'utf8'), serialized)
})
