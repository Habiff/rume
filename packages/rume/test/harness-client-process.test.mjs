// External-process acceptance for the shipped HarnessClient over loopback HTTP.
// This proves a real OS process can be the separately authenticated harness
// connector. It does not claim a vendor model, external agent, provider call or
// native harness wake: callback execution is this fixture's synthetic function.
import test from 'node:test'
import { deliveryStatusForOwner, harnessDeliveryStatusForOwner } from '../src/delivery-status.mjs'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { HarnessClient } from '../src/harness-client.mjs'

const OWNER = 'owner-harness-client-process-test'
const KEYS = {
  alpha: 'alpha-harness-client-process-key-0123456789',
  beta: 'beta-harness-client-process-key-0123456789',
}
const CHILD = fileURLToPath(new URL('./fixtures/harness-client-child.mjs', import.meta.url))

async function runChild(config, home, name) {
  const configPath = join(home, `${name}-config.json`)
  const receiptPath = join(home, `${name}-receipt.json`)
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 })
  const child = spawn(process.execPath, [CHILD, configPath, receiptPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, NO_COLOR: '1' },
  })
  let stdout = ''
  let stderr = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => { stdout += chunk })
  child.stderr.on('data', chunk => { stderr += chunk })
  const timer = setTimeout(() => child.kill('SIGKILL'), 30_000)
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', code => resolve(code))
  })
  clearTimeout(timer)
  assert.equal(status, 0, `harness child failed: ${stderr}\n${stdout}`)
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
  assert.equal(JSON.stringify(receipt).includes(config.secret), false, 'receipt must not expose the connector secret')
  return receipt
}

test('external HarnessClient process receives, ACKs, starts and completes once across restart', async t => {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-client-process-'))
  const options = {
    home,
    host: '127.0.0.1',
    port: 0,
    ownerToken: OWNER,
    agentKey: 'shared-harness-client-process-key',
    agentKeys: KEYS,
    taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
    wake: false,
    updateCheck: false,
  }
  let server = await startRumeServer(options)
  t.after(async () => {
    await server?.close()
    rmSync(home, { recursive: true, force: true })
  })
  const owner = new RumeClient({ url: server.url, ownerToken: OWNER })
  const alpha = new RumeClient({ url: server.url, agentKey: KEYS.alpha })
  const registered = await owner.harnessOwner('register', {
    agent: 'beta', capabilities: ['receipt.sum'], ttlMs: 3_600_000,
  })
  assert.equal(registered.connector.agent, 'beta')
  assert.equal(registered.connector.secret, undefined)
  assert.equal(typeof registered.secret, 'string')

  const created = await alpha.task({
    action: 'create',
    id: 'external-process-task',
    to: 'beta',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [125, 275] },
    correlationId: 'external-process-correlation',
  })
  assert.equal(created.task.state, 'queued')
  assert.equal(created.wake.wakeable, false, 'no live harness process has connected yet')
  const config = {
    url: server.url,
    agentKey: KEYS.beta,
    connectorId: registered.connector.id,
    secret: registered.secret,
    mode: 'complete',
    expectedTaskId: created.task.id,
    expectedAttemptId: created.task.attemptId,
    expectedCorrelationId: created.task.correlationId,
  }

  const first = await runChild(config, home, 'first')
  assert.deepEqual(first.session, {
    agent: 'beta', connectorId: registered.connector.id, capabilities: ['receipt.sum'],
  })
  assert.equal(first.event.taskId, 'external-process-task')
  assert.equal(first.event.attemptId, created.task.attemptId)
  assert.equal(first.event.correlationId, created.task.correlationId)
  assert.deepEqual(first.event.payload, { cents: [125, 275] })
  assert.equal(first.callbacks.ack.state, 'acknowledged')
  assert.equal(first.callbacks.start.state, 'running')
  assert.equal(first.replay.state, 'completed')
  assert.equal(first.replay.duplicate, true)
  assert.deepEqual(first.replay.result, { totalCents: 400 })
  assert.deepEqual(first.after, [], 'completed delivery must not be re-polled')
  const finished = (await alpha.task({ action: 'get', id: created.task.id })).task
  assert.equal(finished.state, 'completed')
  assert.deepEqual(finished.result, { totalCents: 400 })
  const stored = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  assert.equal(stored.harnessDeliveries.length, 1)
  assert.equal(stored.harnessDeliveries[0].state, 'completed')
  assert.equal(stored.harnessConnectors[0].secret, undefined)
  assert.equal(JSON.stringify(stored.harnessConnectors).includes(registered.secret), false)

  // A real server restart drops in-memory sessions. A new authorized process
  // reconnects and must see no replay of the completed delivery or result.
  await server.close()
  server = await startRumeServer(options)
  const reconnectConfig = { ...config, url: server.url, mode: 'reconnect' }
  const second = await runChild(reconnectConfig, home, 'reconnect')
  assert.equal(second.session.agent, 'beta')
  assert.equal(second.heartbeat.ok, true)
  const afterRestart = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  assert.equal(afterRestart.harnessDeliveries.length, 1)
  assert.equal(afterRestart.tasks.find(task => task.id === created.task.id).state, 'completed')
  assert.deepEqual(afterRestart.tasks.find(task => task.id === created.task.id).result, { totalCents: 400 })
  const afterTask = afterRestart.tasks.find(task => task.id === created.task.id)
  assert.equal(afterTask.attempt, 0)
  assert.deepEqual(afterTask.timeline.map(entry => entry.state), ['queued', 'delivered', 'acknowledged', 'running', 'completed'])
  assert.equal(afterRestart.harnessDeliveries[0].resultIdempotencyKey, `result-${created.task.id}`)
  assert.deepEqual(second.after, [])
})

test('external connector cannot authenticate with another agent key or a wrong secret', async t => {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-auth-process-'))
  const ownerToken = 'owner-harness-auth-process'
  const agentKeys = { alpha: KEYS.alpha, beta: KEYS.beta }
  const server = await startRumeServer({
    home,
    host: '127.0.0.1',
    port: 0,
    ownerToken,
    agentKey: 'shared-harness-auth-process',
    agentKeys,
    taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
    wake: false,
    updateCheck: false,
  })
  t.after(async () => {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  })
  const owner = new RumeClient({ url: server.url, ownerToken })
  const registered = await owner.harnessOwner('register', {
    agent: 'beta', capabilities: ['receipt.sum'], ttlMs: 3_600_000,
  })

  const wrongAgent = new HarnessClient({
    url: server.url,
    agentKey: KEYS.alpha,
    connectorId: registered.connector.id,
    secret: registered.secret,
  })
  await assert.rejects(
    wrongAgent.connect(),
    error => (error.code === 'agent-key-mismatch' || error.code === 'connector-forbidden') && error.status === 403,
  )
  wrongAgent.close()

  const wrongSecret = new HarnessClient({
    url: server.url,
    agentKey: KEYS.beta,
    connectorId: registered.connector.id,
    secret: 'wrong-synthetic-harness-secret-0123456789',
  })
  await assert.rejects(
    wrongSecret.connect(),
    error => error.code === 'proof-invalid' && error.status === 403,
  )
  wrongSecret.close()

  const connectors = await owner.harnessOwner('list')
  assert.equal(connectors.connectors.length, 1)
  assert.equal(connectors.connectors[0].secret, undefined)
  assert.equal(connectors.connectors[0].secretVerifier, undefined)
  assert.equal(connectors.connectors[0].connected, false)
  const stored = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  assert.equal(stored.harnessConnectors[0].secret, undefined)
  assert.equal(stored.harnessConnectors[0].secretVerifier.includes(registered.secret), false)
  assert.equal(stored.harnessEvents.length, 0)
  assert.equal(stored.harnessDeliveries.length, 0)
})

test('connector crash after start is not silently redelivered as a fresh execution', async t => {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-inflight-crash-'))
  const ownerToken = 'owner-harness-inflight-crash'
  const options = {
    home,
    host: '127.0.0.1',
    port: 0,
    ownerToken,
    agentKey: 'shared-harness-inflight-crash',
    agentKeys: KEYS,
    taskScopes: { alpha: ['receipt.sum'], beta: ['receipt.sum'] },
    wake: false,
    updateCheck: false,
  }
  let server = await startRumeServer(options)
  t.after(async () => {
    await server?.close()
    rmSync(home, { recursive: true, force: true })
  })
  const owner = new RumeClient({ url: server.url, ownerToken })
  const alpha = new RumeClient({ url: server.url, agentKey: KEYS.alpha })
  const registered = await owner.harnessOwner('register', {
    agent: 'beta', capabilities: ['receipt.sum'], ttlMs: 3_600_000,
  })
  const created = await alpha.task({
    action: 'create',
    id: 'inflight-crash-task',
    to: 'beta',
    capabilityScope: ['receipt.sum'],
    payload: { cents: [700] },
    correlationId: 'inflight-crash-correlation',
  })
  const config = {
    url: server.url,
    agentKey: KEYS.beta,
    connectorId: registered.connector.id,
    secret: registered.secret,
    mode: 'start-only',
    expectedTaskId: created.task.id,
  }
  const first = await runChild(config, home, 'inflight-start')
  assert.equal(first.ack.state, 'acknowledged')
  assert.equal(first.start.state, 'running')
  const beforeCrash = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  assert.equal(beforeCrash.harnessDeliveries.length, 1)
  assert.equal(beforeCrash.harnessDeliveries[0].state, 'running')
  assert.equal(beforeCrash.tasks[0].state, 'running')

  // The process exits before completion. A server restart must not silently
  // turn the in-flight attempt into a new executable delivery.
  await server.close()
  server = await startRumeServer(options)
  const afterServerRestart = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  assert.equal(afterServerRestart.tasks[0].state, 'unknown')
  assert.equal(afterServerRestart.harnessDeliveries[0].state, 'unknown')
  assert.equal(afterServerRestart.tasks[0].timeline.at(-1).note, 'server restarted; reconcile with receiver')
  const publicResponse = await fetch(server.url + '/api/state')
  const restartedPublic = await publicResponse.json()
  assert.equal(publicResponse.status, 401)
  assert.equal(restartedPublic.harness, undefined)
  const restartResponse = await fetch(server.url + '/api/state', {
    headers: { authorization: 'Bearer ' + ownerToken },
  })
  const restartState = await restartResponse.json()
  assert.equal(restartResponse.status, 200)
  assert.ok(restartState.harness)
  assert.equal(restartState.harness.recentDeliveries[0].state, 'unknown')
  assert.deepEqual(harnessDeliveryStatusForOwner({
    ...restartState.harness.recentDeliveries[0],
    connectorConnected: restartState.harness.connectors[0].connected,
  }), {
    state: 'Outcome unknown — do not resend; reconnect the original assistant to reconcile',
    delivered: true, terminal: false, reconcile: true,
  })
  assert.deepEqual(deliveryStatusForOwner({ ...restartState.harness.recentDeliveries[0] }), {
    state: 'Needs attention', delivered: false,
  })
  const reconnect = await runChild({ ...config, url: server.url, mode: 'reconnect', cursor: 0 }, home, 'inflight-reconnect')
  const afterReconnect = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  assert.equal(afterReconnect.tasks[0].state, 'unknown')
  assert.deepEqual(reconnect.after, [], 'an uncertain in-flight attempt must not be redelivered as a fresh event')
  assert.equal(afterReconnect.harnessDeliveries.length, 1)
  assert.equal(afterReconnect.harnessDeliveries[0].state, 'unknown')
  assert.equal(afterReconnect.harnessDeliveries[0].completedAt, null)

  // The same authenticated connector may reconcile the original uncertain
  // attempt by reporting its real result. That is not fresh re-execution.
  const stored = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  const delivery = stored.harnessDeliveries[0]
  // The connector persisted this poll-time event before it crashed. Unlike the
  // raw stored event, it includes deliveryId and is the valid recovery token.
  const reconciled = await runChild({
    ...config,
    url: server.url,
    mode: 'reconcile-complete',
    event: first.event,
  }, home, 'inflight-reconcile')
  assert.equal(reconciled.result.state, 'completed')
  assert.equal(reconciled.result.duplicate, false)
  assert.deepEqual(reconciled.result.result, { totalCents: 700 })
  assert.deepEqual(reconciled.after, [])
  const resolved = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
  assert.equal(resolved.tasks[0].state, 'completed')
  assert.deepEqual(resolved.tasks[0].result, { totalCents: 700 })
  assert.equal(resolved.harnessDeliveries.length, 1)
  assert.equal(resolved.harnessDeliveries[0].state, 'completed')
  assert.equal(resolved.harnessDeliveries[0].id, delivery.id)
  assert.equal(resolved.harnessDeliveries[0].resultIdempotencyKey, 'inflight-crash-result')
  const completedPublic = await fetch(server.url + '/api/state', {
    headers: { authorization: 'Bearer ' + ownerToken },
  }).then(response => response.json())
  assert.deepEqual(harnessDeliveryStatusForOwner(completedPublic.harness.recentDeliveries[0]), {
    state: 'Completed by assistant', delivered: true, terminal: true, reconcile: false,
  })
})
