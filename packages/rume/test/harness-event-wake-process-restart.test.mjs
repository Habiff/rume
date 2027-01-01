// Real process-boundary callback persistence regressions.
// Full harness/server for the thrown case; real adapter + RumeStore for accepted.
// Synthetic loopback/filesystem only: no model, provider, credential file or
// third-party network call.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { createEventWakeCallbacks } from '../src/harness-event-wake.mjs'
import { RumeStore } from '../src/store.mjs'
import { secretProof } from '../src/harness.mjs'

const OWNER = 'owner-callback-process-test'
const SHARED = 'shared-callback-process-key'
const KEYS = {
  alpha: 'alpha-callback-process-key-0123456789abcdef',
  beta: 'beta-callback-process-key-0123456789abcdef',
}
const CREATE = {
  action: 'create',
  to: 'beta',
  capabilityScope: ['receipt.sum'],
  payload: { cents: [1] },
}

async function enroll(home) {
  const server = await startRumeServer({
    home, host: '127.0.0.1', port: 0,
    ownerToken: OWNER, agentKey: SHARED, agentKeys: KEYS,
    taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
    wake: false, updateCheck: false,
  })
  const owner = body => new RumeClient({ url: server.url, ownerToken: OWNER })
    .request('POST', '/api/harness', { body, auth: 'owner' })
  const agent = (name, body) => new RumeClient({ url: server.url, agentKey: KEYS[name] })
    .request('POST', '/api/harness', { body, auth: 'agent' })
  const registered = await owner({ action: 'register', agent: 'beta', capabilities: ['receipt.sum'], ttlMs: 3_600_000 })
  const challenge = await agent('beta', { action: 'challenge', connectorId: registered.connector.id })
  const session = await agent('beta', {
    action: 'connect', connectorId: registered.connector.id,
    nonce: challenge.nonce, proof: secretProof(registered.secret, challenge),
  })
  return { server, owner, agent, registered, session }
}

async function startContext(home) {
  const server = await startRumeServer({
    home, host: '127.0.0.1', port: 0,
    ownerToken: OWNER, agentKey: SHARED, agentKeys: KEYS,
    taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
    wake: false, updateCheck: false,
  })
  const owner = body => new RumeClient({ url: server.url, ownerToken: OWNER })
    .request('POST', '/api/harness', { body, auth: 'owner' })
  const agent = (name, body) => new RumeClient({ url: server.url, agentKey: KEYS[name] })
    .request('POST', '/api/harness', { body, auth: 'agent' })
  return { server, owner, agent }
}

async function reconnect(ctx, registered) {
  const connectorId = registered.connector?.id || registered.connectorId
  const challenge = await ctx.agent('beta', { action: 'challenge', connectorId })
  return ctx.agent('beta', {
    action: 'connect', connectorId,
    nonce: challenge.nonce, proof: secretProof(registered.secret, challenge),
  })
}

async function thrownEnter(home) {
  const ctx = await enroll(home)
  let callbackCalls = 0
  const callbacks = ctx.server.harness.createEventWakeCallbacks()
  const registration = callbacks.register({
    connectorId: ctx.registered.connector.id,
    agent: 'beta',
    sessionId: ctx.session.sessionId,
    onEvent: async () => {
      callbackCalls += 1
      throw Object.assign(new Error('synthetic callback throw'), { code: 'synthetic-throw' })
    },
  })
  const created = await new RumeClient({ url: ctx.server.url, agentKey: KEYS.alpha })
    .task({ ...CREATE, id: 'process-thrown' })
  const delivery = ctx.server.store.data.harnessDeliveries.find(item => item.taskId === created.task.id)
  const receipt = await callbacks.wake({
    connectorId: ctx.registered.connector.id,
    agent: 'beta',
    sessionId: ctx.session.sessionId,
    deliveryId: delivery.id,
    callbackId: registration.callbackId,
  })
  const result = {
    callbackCalls,
    receipt: { accepted: receipt.accepted, acknowledged: receipt.acknowledged, state: receipt.state },
    deliveryId: delivery.id,
    connectorId: ctx.registered.connector.id,
    secret: ctx.registered.secret,
    taskId: created.task.id,
  }
  await ctx.server.close()
  return result
}

async function thrownResume(home) {
  const prior = JSON.parse(readFileSync(join(home, 'thrown-enter.json'), 'utf8'))
  const ctx = await startContext(home)
  const registered = { connectorId: prior.connectorId, secret: prior.secret }
  const session = await reconnect(ctx, registered)
  let callbackCalls = 0
  const callbacks = ctx.server.harness.createEventWakeCallbacks()
  const registration = callbacks.register({
    connectorId: prior.connectorId,
    agent: 'beta',
    sessionId: session.sessionId,
    onEvent: async () => { callbackCalls += 1; return { accepted: true } },
  })
  const receipt = await callbacks.wake({
    connectorId: prior.connectorId,
    agent: 'beta',
    sessionId: session.sessionId,
    deliveryId: prior.deliveryId,
    callbackId: registration.callbackId,
  })
  const delivery = ctx.server.store.data.harnessDeliveries.find(item => item.id === prior.deliveryId)
  const task = ctx.server.store.taskById(prior.taskId)
  const result = {
    callbackCalls,
    receipt: { accepted: receipt.accepted, acknowledged: receipt.acknowledged, state: receipt.state },
    claim: delivery.callbackClaim,
    deliveryState: delivery.state,
    taskState: task.state,
  }
  await ctx.server.close()
  return result
}

function acceptedStoreDelivery(store, deliveryId) {
  const delivery = store.data.harnessDeliveries.find(item => item.id === deliveryId)
  return delivery ? JSON.parse(JSON.stringify(delivery)) : null
}

async function acceptedEnter(home, deliveryId) {
  const store = new RumeStore({ file: join(home, 'rume-data.json') })
  const delivery = {
    id: deliveryId,
    eventId: `event-${deliveryId}`,
    taskId: `task-${deliveryId}`,
    connectorId: 'connector-accepted',
    agent: 'beta',
    attemptId: 'attempt-accepted',
    correlationId: 'correlation-accepted',
    state: 'delivered',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [2] },
  }
  store.data.harnessDeliveries.push(delivery)
  store.touch()
  let callbackCalls = 0
  let ackCalls = 0
  const callbacks = createEventWakeCallbacks({
    store,
    harness: {
      callbackSession: ({ sessionId }) => ({
        sessionId,
        connector: { id: 'connector-accepted', agent: 'beta', capabilities: ['receipt.sum'] },
      }),
      deliveryForCallback: ({ deliveryId: id }) => acceptedStoreDelivery(store, id),
      ack: async () => {
        ackCalls += 1
        const current = store.data.harnessDeliveries.find(item => item.id === deliveryId)
        current.state = 'acknowledged'
        current.acknowledgedAt = new Date().toISOString()
        store.touch()
        return { state: 'acknowledged', changed: true, duplicate: false, acknowledged: true }
      },
    },
  })
  const registration = callbacks.register({
    connectorId: 'connector-accepted', agent: 'beta', sessionId: 'session-before-restart',
    onEvent: async () => { callbackCalls += 1; return { accepted: true } },
  })
  const receipt = await callbacks.wake({
    connectorId: 'connector-accepted', agent: 'beta', sessionId: 'session-before-restart',
    deliveryId, callbackId: registration.callbackId,
  })
  const persisted = store.data.harnessDeliveries.find(item => item.id === deliveryId)
  assert.ok(persisted.callbackClaim, 'accepted claim must be persisted before restart')
  callbacks.close()
  return {
    callbackCalls,
    ackCalls,
    receipt: { accepted: receipt.accepted, acknowledged: receipt.acknowledged, state: receipt.state },
    claim: persisted.callbackClaim,
    deliveryState: persisted.state,
  }
}

async function acceptedResume(home, deliveryId) {
  const store = new RumeStore({ file: join(home, 'rume-data.json') })
  let callbackCalls = 0
  let ackCalls = 0
  const callbacks = createEventWakeCallbacks({
    store,
    harness: {
      callbackSession: ({ sessionId }) => ({
        sessionId,
        connector: { id: 'connector-accepted', agent: 'beta', capabilities: ['receipt.sum'] },
      }),
      deliveryForCallback: ({ deliveryId: id }) => acceptedStoreDelivery(store, id),
      ack: async () => {
        ackCalls += 1
        const current = store.data.harnessDeliveries.find(item => item.id === deliveryId)
        current.state = 'acknowledged'
        current.acknowledgedAt ||= new Date().toISOString()
        store.touch()
        return { state: 'acknowledged', changed: false, duplicate: true, acknowledged: true }
      },
    },
  })
  const registration = callbacks.register({
    connectorId: 'connector-accepted', agent: 'beta', sessionId: 'session-after-restart',
    onEvent: async () => { callbackCalls += 1; return { accepted: true } },
  })
  const receipt = await callbacks.wake({
    connectorId: 'connector-accepted', agent: 'beta', sessionId: 'session-after-restart',
    deliveryId, callbackId: registration.callbackId,
  })
  const persisted = store.data.harnessDeliveries.find(item => item.id === deliveryId)
  callbacks.close()
  return {
    callbackCalls,
    ackCalls,
    receipt: { accepted: receipt.accepted, acknowledged: receipt.acknowledged, duplicate: receipt.duplicate, state: receipt.state },
    claim: persisted.callbackClaim,
    deliveryState: persisted.state,
  }
}

function spawnAccepted(mode, home, deliveryId) {
  const resultFile = join(home, `accepted-${mode}.json`)
  const child = spawnSync(process.execPath, [
    fileURLToPath(import.meta.url), '--rume-callback-child', `accepted-${mode}`, home, deliveryId,
  ], { encoding: 'utf8', timeout: 30_000 })
  assert.equal(child.status, 0, `child failed: ${child.stderr}\n${child.stdout}`)
  return JSON.parse(readFileSync(resultFile, 'utf8'))
}

async function runChild(mode, home, deliveryId) {
  let result
  if (mode === 'thrown-enter') result = await thrownEnter(home)
  else if (mode === 'thrown-resume') result = await thrownResume(home)
  else if (mode === 'accepted-enter') result = await acceptedEnter(home, deliveryId)
  else if (mode === 'accepted-resume') result = await acceptedResume(home, deliveryId)
  else throw new Error(`unknown child mode ${mode}`)
  writeFileSync(join(home, `${mode}.json`), JSON.stringify(result))
}

if (process.argv[2] === '--rume-callback-child') {
  await runChild(process.argv[3], process.argv[4], process.argv[5])
} else {
  test('thrown callback is not replayed or ACKed after a real process restart', () => {
    const home = mkdtempSync(join(tmpdir(), 'rume-process-thrown-'))
    try {
      const entered = spawnSync(process.execPath, [
        fileURLToPath(import.meta.url), '--rume-callback-child', 'thrown-enter', home,
      ], { encoding: 'utf8', timeout: 30_000 })
      assert.equal(entered.status, 0, `child failed: ${entered.stderr}\n${entered.stdout}`)
      const enteredResult = JSON.parse(readFileSync(join(home, 'thrown-enter.json'), 'utf8'))
      assert.equal(enteredResult.callbackCalls, 1)
      assert.equal(enteredResult.receipt.acknowledged, false)
      assert.equal(enteredResult.receipt.state, 'callback-outcome-unknown')
      const resumed = spawnSync(process.execPath, [
        fileURLToPath(import.meta.url), '--rume-callback-child', 'thrown-resume', home,
      ], { encoding: 'utf8', timeout: 30_000 })
      assert.equal(resumed.status, 0, `child failed: ${resumed.stderr}\n${resumed.stdout}`)
      const resumedResult = JSON.parse(readFileSync(join(home, 'thrown-resume.json'), 'utf8'))
      assert.equal(resumedResult.callbackCalls, 0)
      assert.equal(resumedResult.receipt.accepted, false)
      assert.equal(resumedResult.receipt.acknowledged, false)
      assert.equal(resumedResult.receipt.state, 'callback-outcome-unknown')
      assert.equal(resumedResult.claim.state, 'entered')
      assert.equal(resumedResult.claim.accepted, false)
      assert.equal(resumedResult.taskState, 'queued')
      assert.ok(['queued', 'delivered'].includes(resumedResult.deliveryState))
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  test('accepted claim survives restart and reconciles ACK without callback re-entry', () => {
    const home = mkdtempSync(join(tmpdir(), 'rume-process-accepted-'))
    const deliveryId = 'delivery-accepted-restart'
    try {
      const entered = spawnAccepted('enter', home, deliveryId)
      assert.equal(entered.callbackCalls, 1)
      assert.equal(entered.ackCalls, 1)
      assert.equal(entered.receipt.accepted, true)
      assert.equal(entered.receipt.acknowledged, true)
      assert.equal(entered.claim.state, 'accepted')
      assert.equal(entered.deliveryState, 'acknowledged')
      const resumed = spawnAccepted('resume', home, deliveryId)
      assert.equal(resumed.callbackCalls, 0)
      assert.equal(resumed.ackCalls, 0)
      assert.equal(resumed.receipt.accepted, true)
      assert.equal(resumed.receipt.acknowledged, true)
      assert.equal(resumed.claim.state, 'accepted')
      assert.equal(resumed.deliveryState, 'acknowledged')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
}