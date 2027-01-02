// Harness delivery reconnect/resume regression.
// Synthetic loopback credentials only: not a vendor model, live harness, or
// installed product test.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { HarnessClient } from '../src/harness-client.mjs'

const OWNER = 'owner-test-token-0123456789abcdef'
const KEYS = {
  parent: 'parent-test-key-0123456789abcdef',
  child: 'child-test-key-0123456789abcdef',
}

function options(home) {
  return {
    home,
    port: 0,
    host: '127.0.0.1',
    ownerToken: OWNER,
    agentKey: 'shared-test-key-0123456789abcdef',
    agentKeys: KEYS,
    taskScopes: {
      parent: ['receipt.sum', 'review'],
      child: ['receipt.sum'],
    },
    wake: false,
    updateCheck: false,
  }
}

async function createConnector(owner, agent = 'parent') {
  const registered = await owner.harnessOwner('register', {
    agent,
    capabilities: ['receipt.sum'],
    ttlMs: 3_600_000,
  })
  assert.equal(typeof registered.secret, 'string')
  assert.equal(registered.connector.secret, undefined)
  return { connectorId: registered.connector.id, secret: registered.secret }
}

async function reconnect(server, credential, agent = 'parent') {
  const client = new HarnessClient({
    url: server.url,
    agentKey: KEYS[agent],
    connectorId: credential.connectorId,
    secret: credential.secret,
  })
  const session = await client.connect()
  return { client, session }
}

async function createTask(owner, id, { to = 'parent', payload = { cents: [100, 250] } } = {}) {
  return owner.task({
    action: 'create',
    id,
    to,
    capabilityScope: ['receipt.sum'],
    payload,
    requiresApproval: false,
  })
}

test('HarnessClient reconnects after server restart and reconciles without replay', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-reconnect-'))
  let server
  try {
    server = await startRumeServer(options(home))
    const owner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const credential = await createConnector(owner)
    const first = await reconnect(server, credential)
    assert.equal(first.session.agent, 'parent')
    const created = await createTask(owner, 'task-reconnect')
    const originalAttempt = created.task.attemptId
    const events = await first.client.poll({ wait: 0 })
    assert.equal(events.length, 1)
    assert.equal(events[0].taskId, 'task-reconnect')
    assert.equal(events[0].attemptId, originalAttempt)

    // Persist pickup before the process dies.
    await first.client.ack(events[0])
    const started = await first.client.start(events[0])
    assert.equal(started.state, 'running')
    const cursor = first.client.cursor
    first.client.close()
    await server.close()

    // New process, same home and same connector credential. The old in-memory
    // session must be invalid and started work must be unknown before the
    // connector reconnects. Reconnect must not rerun the old payload.
    server = await startRumeServer(options(home))
    const resumedOwner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const state = await resumedOwner.state()
    const task = state.tasks.find((item) => item.id === 'task-reconnect')
    assert.ok(task, 'task survives restart')
    assert.equal(task.state, 'unknown')
    assert.equal(task.attemptId, originalAttempt)
    assert.equal(task.unknownAt !== null, true)
    const preReconnect = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
    assert.equal(preReconnect.harnessDeliveries[0].state, 'unknown')
    assert.equal(preReconnect.harnessDeliveries[0].completedAt, null)

    const resumed = await reconnect(server, credential)
    assert.notEqual(resumed.session.sessionId, first.session.sessionId)
    const replayed = await resumed.client.poll({ wait: 0 })
    assert.deepEqual(replayed, [], 'unknown in-flight delivery is not replayed as fresh work')
    assert.equal(resumed.client.cursor, 0, 'fresh client starts at the durable queue cursor, not an in-memory position')

    // Reconciliation uses the original poll-time event the connector had
    // already persisted. It does not create a fresh attempt or execute twice.
    const completed = await resumed.client.complete(
      events[0], { note: 'reconciled completion' }, 'result-task-reconnect',
    )
    assert.equal(completed.state, 'completed')
    assert.equal(completed.duplicate, false)
    const after = await resumed.client.poll({ wait: 0 })
    assert.deepEqual(after, [], 'reconciled attempt is not delivered again')
    resumed.client.close()

    const finalTask = (await resumedOwner.task({ action: 'get', id: 'task-reconnect' })).task
    assert.equal(finalTask.state, 'completed')
    assert.deepEqual(finalTask.result, { note: 'reconciled completion' })
    assert.equal(finalTask.attempt, 0, 'one execution attempt survives reconnect')
    assert.equal(finalTask.attempts.length, 0)
    const stored = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
    assert.equal(stored.harnessDeliveries.length, 1, 'reconnect does not duplicate the delivery row')
    assert.equal(stored.harnessDeliveries[0].attemptId, originalAttempt)
    assert.equal(stored.harnessDeliveries[0].state, 'completed')
  } finally {
    if (server) await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('HarnessClient reconnect preserves failed terminal state without replay', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-reconnect-failed-'))
  let server
  try {
    server = await startRumeServer(options(home))
    const owner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const credential = await createConnector(owner)
    const first = await reconnect(server, credential)
    const created = await createTask(owner, 'task-failed')
    const originalAttempt = created.task.attemptId
    const events = await first.client.poll({ wait: 0 })
    assert.equal(events.length, 1)
    await first.client.ack(events[0])
    await first.client.start(events[0])
    const failed = await first.client.fail(events[0], { reason: 'connector stopped' }, 'failure-task-failed')
    assert.equal(failed.state, 'failed')
    first.client.close()
    await server.close()

    server = await startRumeServer(options(home))
    const resumedOwner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const resumed = await reconnect(server, credential)
    assert.deepEqual(await resumed.client.poll({ wait: 0 }), [], 'terminal delivery is not replayed')
    const finalTask = (await resumedOwner.task({ action: 'get', id: 'task-failed' })).task
    assert.equal(finalTask.state, 'failed')
    assert.equal(finalTask.attempts.length, 0)
    const stored = JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8'))
    assert.equal(stored.harnessDeliveries[0].state, 'failed')
    assert.equal(stored.harnessDeliveries[0].attemptId, originalAttempt)
    resumed.client.close()
  } finally {
    if (server) await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('HarnessClient reconnect keeps unknown running outcomes visible but not executable', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-reconnect-unknown-'))
  let server
  try {
    server = await startRumeServer(options(home))
    const owner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const credential = await createConnector(owner)
    const first = await reconnect(server, credential)
    const created = await createTask(owner, 'task-unknown')
    const originalAttempt = created.task.attemptId
    const events = await first.client.poll({ wait: 0 })
    assert.equal(events.length, 1)
    await first.client.ack(events[0])
    await first.client.start(events[0])
    first.client.close()
    await server.close()

    server = await startRumeServer(options(home))
    const resumedOwner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const resumed = await reconnect(server, credential)
    assert.deepEqual(await resumed.client.poll({ wait: 0 }), [], 'unknown delivery is not replayed')
    const finalState = await resumedOwner.state()
    assert.equal(finalState.tasks.find((item) => item.id === 'task-unknown').state, 'unknown')
    assert.equal(finalState.harness.recentDeliveries[0].state, 'unknown')
    const completed = await resumed.client.complete(
      events[0], { note: 'reconciled unknown' }, 'result-task-unknown',
    )
    assert.equal(completed.state, 'completed')
    const reconciled = await resumedOwner.state()
    assert.equal(reconciled.tasks.find((item) => item.id === 'task-unknown').state, 'completed')
    assert.deepEqual(await resumed.client.poll({ wait: 0 }), [], 'reconciled unknown is not replayed')
    resumed.client.close()
  } finally {
    if (server) await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('HarnessClient reconnect resumes queued and acknowledged deliveries in order', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-harness-reconnect-multi-'))
  let server
  try {
    server = await startRumeServer(options(home))
    const owner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const credential = await createConnector(owner)
    const first = await reconnect(server, credential)
    const a = await createTask(owner, 'task-a', { payload: { cents: [1] } })
    const b = await createTask(owner, 'task-b', { payload: { cents: [2] } })
    const c = await createTask(owner, 'task-c', { payload: { cents: [3] } })
    const initial = await first.client.poll({ wait: 0 })
    assert.equal(initial.length, 3)
    const byId = new Map(initial.map(event => [event.taskId, event]))
    await first.client.ack(byId.get('task-a'))
    await first.client.start(byId.get('task-a'))
    await first.client.ack(byId.get('task-b'))
    first.client.close()
    await server.close()

    server = await startRumeServer(options(home))
    const resumed = await reconnect(server, credential)
    const recovered = await resumed.client.poll({ wait: 0 })
    // task-a was started, so it becomes unknown and must not be re-executed.
    // The unstarted delivered and queued work remains recoverable once.
    assert.deepEqual(recovered.map(event => event.taskId), ['task-b', 'task-c'])
    assert.deepEqual(recovered.map(event => event.attemptId), [b.task.attemptId, c.task.attemptId])
    const resumedOwner = new RumeClient({ url: server.url, ownerToken: OWNER })
    const state = await resumedOwner.state()
    const uncertain = state.tasks.find(task => task.id === 'task-a')
    assert.equal(uncertain.state, 'unknown')
    assert.equal(uncertain.attemptId, a.task.attemptId)
    assert.equal(state.harness.recentDeliveries.find(delivery => delivery.taskId === 'task-a').state, 'unknown')
    assert.equal(new Set(recovered.map(event => event.deliveryId)).size, 2, 'distinct durable deliveries')
    resumed.client.close()
  } finally {
    if (server) await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})
