import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'
import { RumeStore } from '../src/store.mjs'
import { normalizeTask } from '../src/tasks.mjs'
import { runReceipt } from '../src/receipt-runner.mjs'

const agentKeys = { alpha: 'test-alpha-key', beta: 'test-beta-key', gamma: 'test-gamma-key' }
const ownerToken = 'owner-only-test-key'
const create = { action: 'create', id: 'order-1', to: 'beta', capabilityScope: ['receipt.sum'], payload: { cents: [789, 11] } }
const take = { action: 'take' }
const proof = ({ id, attemptId, correlationId }) => ({ id, attemptId, correlationId })

async function room(t) {
  const home = mkdtempSync(join(tmpdir(), 'rume-tasks-'))
  let clock = Date.now()
  let server
  t.after(async () => {
    await server?.close()
    rmSync(home, { recursive: true, force: true })
  })
  const restart = async () => {
    await server?.close()
    server = await startRumeServer({ home, host: '127.0.0.1', port: 0, wake: false, ownerToken,
      agentKey: 'test-shared-key', agentKeys, now: () => clock,
      taskScopes: { alpha: ['review', 'receipt.sum'], beta: ['review', 'receipt.sum'] } })
  }
  await restart()
  const client = name => new RumeClient({ url: server.url, agentKey: agentKeys[name] || 'test-shared-key' })
  const as = name => body => client(name).task(body)
  const owner = body => new RumeClient({ url: server.url, ownerToken }).task(body, 'owner')
  return { a: as('alpha'), b: as('beta'), c: as('gamma'), shared: as('shared'), client, owner, restart,
    advance: ms => { clock += ms }, get server() { return server },
    disk: () => JSON.parse(readFileSync(join(home, 'rume-data.json'), 'utf8')).tasks }
}

test('loopback: offline queue, lost create/take/result responses, restart and real receipt adapter', async t => {
  const r = await room(t)
  await r.a(create)
  assert.equal(r.disk()[0].state, 'queued')
  await r.restart()
  assert.equal((await r.a(create)).duplicate, true)
  await assert.rejects(r.a({ ...create, payload: { cents: [5] } }), { status: 409 })
  const first = (await r.b(take)).tasks[0]
  assert.equal(first.state, 'delivered')
  assert.equal(first.result, null)
  await r.restart()
  assert.equal((await r.b(take)).tasks[0].deliveryId, first.deliveryId)
  await assert.rejects(r.b({ ...proof(first), action: 'complete', result: { totalCents: 800 } }), { status: 409 })
  await runReceipt(r.client('beta'), first.id)
  await r.restart()
  const reply = { action: 'complete', ...proof(first), result: { totalCents: 800 } }
  assert.equal((await r.b(reply)).duplicate, true)
  await assert.rejects(r.b({ ...reply, result: { totalCents: 1 } }), { status: 409 })
  const receipt = (await r.a({ action: 'get', id: first.id })).task
  assert.deepEqual(receipt.result, reply.result)
  assert.deepEqual(receipt.timeline.map(e => e.state), ['queued', 'delivered', 'acknowledged', 'running', 'completed'])
  assert.equal(r.disk().length, 1)
})

test('loopback: shared key, forged sender, wrong recipient, denied capability and malformed payloads', async t => {
  const r = await room(t)
  await assert.rejects(r.shared(create), { status: 403 })
  await assert.rejects(r.a({ ...create, from: 'gamma' }), { status: 403 })
  await assert.rejects(r.a({ ...create, to: 'unknown' }), { status: 403 })
  await assert.rejects(r.a({ ...create, to: 'gamma', capabilityScope: ['review'] }), { status: 403 })
  for (const payload of [null, [], { cents: ['2'] }, { cents: [1], command: 'ignored' }, { text: 'é'.repeat(9000) }]) {
    await assert.rejects(r.a({ ...create, payload }), { status: 400 })
  }
  await r.a(create)
  const task = (await r.b(take)).tasks[0]
  await assert.rejects(r.c({ action: 'ack', ...proof(task) }), { status: 404 })
  await assert.rejects(r.a({ action: 'complete', ...proof(task), result: { totalCents: 800 } }), { status: 403 })
  await assert.rejects(r.b({ action: 'cancel', id: task.id }), { status: 403 })
})

test('loopback: exact approval, deny, pause and revoke fence execution', async t => {
  const r = await room(t)
  const request = { ...create, capabilityScope: ['review'], payload: { item: 'receipt' }, approvalRequired: false }
  const { task } = await r.a(request)
  const { id, approval: { fingerprint } } = task
  assert.equal((await r.b(take)).count, 0)
  assert.equal((await r.b({ action: 'list' })).count, 0)
  await assert.rejects(r.a({ action: 'approve', id, fingerprint }), { status: 403 })
  await assert.rejects(r.owner({ action: 'approve', id, fingerprint: 'wrong' }), { status: 400 })
  await r.owner({ action: 'deny', id })
  const next = (await r.a({ ...request, id: 'second' })).task
  await assert.rejects(r.owner({ action: 'approve', id: next.id, fingerprint }), { status: 400 })
  await r.owner({ action: 'approve', id: next.id, fingerprint: next.approval.fingerprint })
  r.server.store.setPaused(true)
  await assert.rejects(r.b(take), { status: 409 })
  r.server.store.setPaused(false)
  const accepted = (await r.b(take)).tasks[0]
  await r.b({ ...proof(accepted), action: 'ack' })
  await r.owner({ action: 'revoke', id: accepted.id })
  await assert.rejects(r.b({ ...proof(accepted), action: 'start' }), { status: 409 })
})

test('loopback: uncertain execution survives restart; late results never override cancellation or expiry', async t => {
  const r = await room(t)
  for (const id of ['cancelled', 'expired', 'completed']) {
    await r.a({ ...create, id, ttlMs: 1000 })
    const attempt = proof((await r.b(take)).tasks[0])
    await r.b({ ...attempt, action: 'ack' })
    await r.b({ ...attempt, action: 'start' })
    await r.restart()
    assert.equal(r.disk().at(-1).state, 'unknown')
    await assert.rejects(r.a({ ...attempt, action: 'retry' }), { status: 409 })
    if (id === 'cancelled') await r.a({ action: 'cancel', id })
    if (id === 'expired') r.advance(1000)
    const response = await r.b({ ...attempt, action: 'complete', result: { totalCents: 800 } })
    assert.equal(response.task.state, id)
    assert.equal(!!response.late, id !== 'completed')
  }
})

test('loopback: exponential backoff, retry ceiling and stale attempt rejection', async t => {
  const r = await room(t)
  await r.a(create)
  for (let i = 0; i < 5; i++) {
    const attempt = proof((await r.b(take)).tasks[0])
    await r.b({ ...attempt, action: 'ack' })
    await r.b({ ...attempt, action: 'fail', failure: { code: 'offline' } })
    const retry = { ...attempt, action: 'retry' }
    await assert.rejects(r.a(retry), { code: 'retry-backoff' })
    r.advance(1000 * 2 ** i)
    if (i === 4) await assert.rejects(r.a(retry), { code: 'retry-limit' })
    else {
      await r.a(retry)
      await assert.rejects(r.b({ ...attempt, action: 'ack' }), { code: 'attempt-mismatch' })
    }
  }
})

test('fault injection: failed persistence cannot ACK or leak a phantom transition', async t => {
  const r = await room(t)
  await r.a(create)
  const attempt = proof((await r.b(take)).tasks[0])
  const store = r.server.store
  const write = store.write
  store.write = () => { throw new Error('simulated disk full') }
  await assert.rejects(r.b({ ...attempt, action: 'ack' }), { status: 503 })
  store.write = write
  assert.equal(store.taskById(attempt.id).state, 'delivered')
  assert.equal(r.disk()[0].state, 'delivered')
  assert.equal((await r.b({ ...attempt, action: 'ack' })).changed, true)
})

test('fault injection: backup failure leaves the source intact', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rume-backup-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'bad.json')
  writeFileSync(file, '{broken')
  class FullDisk extends RumeStore { backupCorrupt() { throw new Error('disk full') } }
  assert.throws(() => new FullDisk({ file }), /disk full/)
  assert.equal(readFileSync(file, 'utf8'), '{broken')
})

test('loopback MCP HTTP: a shared key cannot reuse a bound agent session', async t => {
  const r = await room(t)
  const rpc = (token, session, method, params) => fetch(r.server.url + '/mcp?agent=alpha', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  const init = await rpc(agentKeys.alpha, '', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'local', version: '1' } })
  const session = init.headers.get('mcp-session-id')
  assert.ok(session)
  const params = { name: 'rume_task', arguments: create }
  assert.equal((await rpc('test-shared-key', session, 'tools/call', params)).status, 403)
  const response = await rpc(agentKeys.alpha, session, 'tools/call', params)
  assert.equal((await response.json()).result.structuredContent.task.state, 'queued')
})

test('loopback only: relay defaults off and accepts only named-key task tools when enabled', async t => {
  const home = mkdtempSync(join(tmpdir(), 'rume-relay-'))
  const env = {}
  const server = await startRumeServer({ home, env, port: 0, host: '127.0.0.1', wake: false,
    ownerToken, agentKeys, agentKey: 'shared-test' })
  t.after(async () => { await server.close(); rmSync(home, { recursive: true, force: true }) })
  const post = (token, method, params = {}) => fetch(server.url + '/relay/mcp', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  assert.equal((await post(agentKeys.alpha, 'tools/list')).status, 403)
  env.HABIFF_RUME_TASK_RELAY = '1'
  assert.equal((await post('shared-test', 'tools/list')).status, 401)
  assert.equal((await post(agentKeys.alpha, 'tools/call', { name: 'rume_send' })).status, 403)
  const list = await (await post(agentKeys.alpha, 'tools/list')).json()
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['rume_task'])
})


test('fault injection: malformed completed receipts are rejected before persistent repair', t => {
  const dir = mkdtempSync(join(tmpdir(), 'rume-normalize-'))
  const file = join(dir, 'data.json')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const store = new RumeStore({ file })
  const { task } = store.createTask({ id: 'done', to: 'beta', capabilityScope: ['receipt.sum'], payload: { cents: [1] } }, { sender: 'alpha', role: 'agent' })
  const proof = { id: task.id, attemptId: task.attemptId, correlationId: task.correlationId }
  store.takeTasks({ recipient: 'beta' })
  assert.throws(() => store.acknowledgeTask(task.id, proof), { code: 'recipient-required' })
  assert.throws(() => store.acknowledgeTask(task.id, { ...proof, actor: 'gamma' }), { code: 'recipient-required' })
  assert.throws(() => store.startTask(task.id, proof), { code: 'recipient-required' })
  store.acknowledgeTask(task.id, { ...proof, actor: 'beta' })
  assert.throws(() => store.startTask(task.id, { ...proof, actor: 'gamma' }), { code: 'recipient-required' })
  store.startTask(task.id, { ...proof, actor: 'beta' })
  store.completeTask(task.id, { ...proof, actor: 'beta', result: { totalCents: 1 } })
  const disk = JSON.parse(readFileSync(file, 'utf8'))
  const stored = disk.tasks[0]
  assert.equal(stored.recipient, 'beta')
  assert.equal(stored.state, 'completed')
  assert.deepEqual(stored.result, { totalCents: 1 })
  const normalized = normalizeTask(stored)
  assert.ok(normalized, 'valid completed beta receipt must survive normalization')
  assert.deepEqual(normalized.result, stored.result)
  assert.deepEqual(new RumeStore({ file }).data.tasks[0].result, stored.result)
  for (const result of [[], 'bad', {}, { totalCents: 1, oversized: 'x'.repeat(20000) }]) {
    const damaged = { ...disk, tasks: [{ ...disk.tasks[0], result }] }
    assert.equal(normalizeTask(damaged.tasks[0]), null)
    const serialized = JSON.stringify(damaged)
    writeFileSync(file, serialized)
    assert.throws(() => new RumeStore({ file }), /Invalid Rume data/)
    assert.equal(readFileSync(file, 'utf8'), serialized)
  }
})
