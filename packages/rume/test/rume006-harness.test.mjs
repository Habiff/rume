import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { startRumeServer } from '../src/server.mjs'

const O = 'owner-rume006-token-0123456789abcdef'
const K = 'agent-rume006-shared-0123456789abcdef'
const KA = 'agent-alpha-rume006-0123456789abcdef'
const KB = 'agent-beta-rume006-0123456789abcdef'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waitFor = async (fn, ms = 5000) => {
  const t = Date.now()
  for (;;) {
    if (await fn()) return
    if (Date.now() - t > ms) throw new Error('timeout')
    await sleep(25)
  }
}

async function start(opts = {}) {
  const home = opts.home || mkdtempSync(join(tmpdir(), 'r6-'))
  const own = !opts.home
  const server = await startRumeServer({ home, port: 0, host: '127.0.0.1', ownerToken: O, agentKey: K, ...opts })
  const call = async (m, p, tok, body, hdr = {}) => {
    const h = { ...hdr }
    if (tok) h.Authorization = `Bearer ${tok}`
    if (body !== undefined) h['Content-Type'] = 'application/json'
    const r = await fetch(server.url + p, { method: m, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined })
    const text = await r.text()
    let json = null
    try { json = text ? JSON.parse(text) : null } catch {}
    return { status: r.status, json, text, headers: r.headers }
  }
  const reg = async (name, tok = K) => {
    const r = await call('POST', '/api/agents/register', tok, { name, project: 'Rume', task: 'r6' })
    assert.equal(r.status, 200, r.text)
    return r.json.agent
  }
  const off = (n) => {
    server.store.data.agents[n].lastSeen = new Date(Date.now() - 600000).toISOString()
    server.store.data.agents[n].liveAt = null
  }
  return {
    server, url: server.url, call, reg, off,
    owner: (m, p, b) => call(m, p, O, b),
    agent: (m, p, b, t = K) => call(m, p, t, b),
    close: async () => { await server.close(); if (own) rmSync(home, { recursive: true, force: true }) },
  }
}

test('RUME-006 scoped auth denies cross-agent and unauthenticated access', async () => {
  const c = await start({ wake: false, agentKeys: { alpha: KA, beta: KB } })
  try {
    for (const [m, p, b] of [
      ['POST', '/api/agents/register', { name: 'alpha' }],
      ['POST', '/api/agents/presence', { name: 'alpha' }],
      ['POST', '/api/messages', { from: 'alpha', text: 'hi' }],
      ['GET', '/api/inbox?agent=alpha'],
      ['GET', '/api/state'],
      ['GET', '/api/events'],
      ['POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }],
    ]) {
      const r = await c.call(m, p, '', b)
      assert.equal(r.status, 401)
      assert.equal(r.json?.code, 'unauthorized')
    }
    await c.reg('alpha', KA)
    await c.reg('beta', KB)
    for (const [m, p, b] of [
      ['POST', '/api/agents/register', { name: 'beta' }],
      ['POST', '/api/agents/heartbeat', { name: 'beta' }],
      ['POST', '/api/agents/presence', { name: 'beta' }],
      ['POST', '/api/agents/identity', { name: 'beta', task: 'x' }],
      ['POST', '/api/agents/facts/add', { name: 'beta', fact: { q: 'q', a: 'a' } }],
      ['POST', '/api/messages', { from: 'beta', text: 'x' }],
      ['GET', '/api/inbox?agent=beta'],
    ]) {
      const r = await c.agent(m, p, b, KA)
      assert.equal(r.status, 403)
      assert.equal(r.json?.code, 'agent-key-mismatch')
    }
    for (const [m, p, b] of [['GET', '/api/state'], ['GET', '/api/events'], ['POST', '/api/agents/mode', { name: 'alpha', mode: 'off' }]]) {
      const r = await c.agent(m, p, b, KA)
      assert.equal(r.status, 403)
      assert.equal(r.json?.code, 'owner-required')
    }
    const init = await c.call('POST', '/mcp', KA, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'r6', version: '1' } } }, { Accept: 'application/json, text/event-stream' })
    assert.equal(init.status, 200)
    const sid = init.headers.get('mcp-session-id')
    assert.ok(sid)
    assert.equal((await c.call('POST', '/mcp', KB, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, { 'Mcp-Session-Id': sid })).json?.code, 'agent-key-mismatch')
    assert.equal((await c.call('DELETE', '/mcp', KB, undefined, { 'Mcp-Session-Id': sid })).status, 403)
    assert.equal((await c.call('DELETE', '/mcp', K, undefined, { 'Mcp-Session-Id': sid, 'X-Rume-Agent': 'beta' })).status, 403)
  } finally { await c.close() }
})

test('RUME-006 webhook ACK distinct from execution with correlation IDs and idempotency', async () => {
  const ev = []
  const c = await start({
    fetchImpl: async (url, init) => { ev.push({ hdr: init.headers, raw: init.body, body: JSON.parse(init.body) }); return { status: 200 } },
    wake: { graceSeconds: 0.05, sweepSeconds: 30, agents: { rem: { webhook: 'https://hooks.synthetic.invalid/r6', secret: 's6' } } },
    agentKeys: { rem: KA },
  })
  try {
    await c.reg('rem', KA)
    c.off('rem')
    const s = await c.owner('POST', '/api/messages', { to: ['rem', '@rem'], text: '@rem @rem corr check' })
    assert.equal(s.status, 200)
    assert.equal(s.json.routed, 'to')
    assert.equal(s.json.deliveries.length, 1)
    const { id: mid } = s.json.message
    const { threadId: tid } = s.json
    const did = s.json.deliveries[0].id
    await waitFor(() => ev.length === 1)
    assert.equal(ev[0].hdr['X-Rume-Signature'], 'sha256=' + createHmac('sha256', 's6').update(ev[0].raw).digest('hex'))
    assert.equal(ev[0].body.messages[0].id, mid)
    assert.equal(ev[0].body.messages[0].threadId, tid)
    await sleep(120)
    const ack = await c.owner('GET', `/api/messages/status?id=${encodeURIComponent(mid)}`)
    assert.equal(ack.json.deliveries[0].state, 'queued')
    assert.equal(ack.json.replies.length, 0)
    assert.match(c.server.store.data.agents.rem.lastWake.outcome, /webhook answered 200/)
    const i1 = await c.agent('GET', '/api/inbox', undefined, KA)
    assert.equal(i1.json.count, 1)
    assert.equal(i1.json.messages[0].deliveryId, did)
    assert.equal(i1.json.messages[0].id, mid)
    assert.equal(i1.json.messages[0].threadId, tid)
    assert.deepEqual(i1.json.messages[0].to, ['rem'])
    assert.equal((await c.agent('GET', '/api/inbox', undefined, KA)).json.count, 0)
    c.server.waker.onDeliveries(s.json.deliveries)
    c.server.waker.sweep()
    await sleep(120)
    assert.equal(ev.length, 1)
    const rep = await c.agent('POST', '/api/messages', { replyTo: mid, text: 'done' }, KA)
    assert.equal(rep.json.message.replyTo, mid)
    assert.equal(rep.json.message.threadId, tid)
    const term = await c.owner('GET', `/api/messages/status?id=${encodeURIComponent(mid)}`)
    assert.equal(term.json.deliveries[0].state, 'delivered')
    assert.equal(term.json.replies.length, 1)
    assert.equal((await c.owner('POST', '/api/threads/resolve', { messageId: mid })).json.resolved, true)
    assert.equal((await c.owner('POST', '/api/threads/resolve', { messageId: mid })).json.cancelled, 0)
  } finally { await c.close() }
})

test('RUME-006 reconnect resume, negative controls, and NOT_WAKEABLE fallback', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'r6r-'))
  const dataFile = join(dir, 'room.json')
  let c = await start({ dataFile, wake: { defaultMode: 'off', agents: {} }, agentKeys: { rover: KA } })
  try {
    await c.reg('rover', KA)
    c.off('rover')
    assert.equal((await c.owner('GET', '/api/messages/status')).json.code, 'id-required')
    assert.equal((await c.owner('GET', '/api/messages/status?id=00000000-0000-0000-0000-000000000000')).status, 404)
    assert.equal((await c.owner('POST', '/api/threads/resolve', {})).json.code, 'message-id-required')
    assert.equal((await c.owner('POST', '/api/messages', { to: ['rover'], replyTo: '00000000-0000-0000-0000-000000000000', text: 'x' })).json.code, 'reply-target-not-found')
    assert.equal((await c.owner('POST', '/api/agents/mode', { name: 'rover', mode: 'bogus' })).json.code, 'invalid-wake-mode')
    assert.equal((await c.owner('POST', '/api/agents/mode', { name: 'rover', mode: 'full-agent' })).json.code, 'wake-target-required')
    c.server.store.data.agents.rover.wakeMode = 'full-agent'
    assert.equal(c.server.waker.isWakeable('rover'), false)
    const q = await c.owner('POST', '/api/messages', { to: ['rover', '@rover'], text: '@rover @rover missed' })
    assert.equal(q.json.deliveries.length, 1)
    assert.deepEqual(q.json.notWakeable, [{ recipient: 'rover', reason: 'NOT_WAKEABLE', fallback: 'live-inbox' }])
    const ac = new AbortController()
    setTimeout(() => ac.abort(), 40)
    await assert.rejects(fetch(c.url + '/api/inbox?wait=2', { headers: { Authorization: `Bearer ${KA}` }, signal: ac.signal }))
    await c.close()
    c = await start({ dataFile, wake: false, agentKeys: { rover: KA } })
    assert.equal((await c.owner('GET', `/api/messages/status?id=${encodeURIComponent(q.json.message.id)}`)).json.deliveries[0].state, 'queued')
    const r1 = await c.agent('GET', '/api/inbox', undefined, KA)
    assert.equal(r1.json.count, 1)
    assert.equal(r1.json.messages[0].id, q.json.message.id)
    assert.equal((await c.agent('GET', '/api/inbox', undefined, KA)).json.count, 0)
  } finally {
    await c.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('RUME-006 F1 indirect route warnings, @team exclusion, and F2 blocked fallback', async () => {
  const c = await start({ wake: false, pairLimit: 1, agentKeys: { sender: KA, offlinew: KB } })
  try {
    await c.reg('sender', KA)
    await c.reg('offlinew', KB)
    c.off('offlinew')

    // R6-07: @team excludes offline non-wakeable agents
    const team = await c.owner('POST', '/api/messages', { text: '@team status?' })
    assert.deepEqual(team.json.deliveries.map((d) => d.recipient), ['sender'])
    assert.deepEqual(team.json.notWakeable, [])

    // R6-06 (F1): indirect default-agent routing emits NOT_WAKEABLE
    await c.owner('POST', '/api/control', { defaultAgent: 'offlinew' })
    const def = await c.owner('POST', '/api/messages', { text: 'indirect default route' })
    assert.equal(def.json.routed, 'default-agent')
    assert.equal(def.json.deliveries.length, 1)
    assert.equal(def.json.deliveries[0].recipient, 'offlinew')
    assert.deepEqual(def.json.notWakeable, [{ recipient: 'offlinew', reason: 'NOT_WAKEABLE', fallback: 'live-inbox' }])

    // R6-06 (F1): indirect thread-participant routing emits NOT_WAKEABLE
    await c.owner('POST', '/api/control', { defaultAgent: null })
    const thr = await c.owner('POST', '/api/messages', { replyTo: def.json.message.id, text: 'indirect thread followup' })
    assert.equal(thr.json.routed, 'thread')
    assert.deepEqual(thr.json.notWakeable, [{ recipient: 'offlinew', reason: 'NOT_WAKEABLE', fallback: 'live-inbox' }])

    // R6-08 (F2): pair-limit blocked send must not report notWakeable or queued fallback wording
    const first = await c.agent('POST', '/api/messages', { to: ['offlinew'], text: 'msg1' }, KA)
    assert.equal(first.json.deliveries.length, 1)
    assert.equal(first.json.notWakeable.length, 1)
    const blocked = await c.agent('POST', '/api/messages', { to: ['offlinew'], text: 'msg2 blocked' }, KA)
    assert.equal(blocked.json.deliveries.length, 0)
    assert.deepEqual(blocked.json.blocked, [{ recipient: 'offlinew', reason: 'pair-limit' }])
    assert.deepEqual(blocked.json.notWakeable, [])

    // R6-04: MCP rume_send surfaces NOT_WAKEABLE fallback wording only when queued
    const init = await c.call('POST', '/mcp', KA, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'r6', version: '1' } } }, { Accept: 'application/json, text/event-stream' })
    const sid = init.headers.get('mcp-session-id')
    const mcpBlocked = await c.call('POST', '/mcp', KA, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'rume_send', arguments: { to: 'offlinew', text: 'still blocked' } } }, { 'Mcp-Session-Id': sid })
    const sc = mcpBlocked.json.result.structuredContent
    assert.equal(sc.deliveries.length, 0)
    assert.equal(sc.fallback, undefined)
  } finally { await c.close() }
})

test('RUME-006 pause/resume, bystander long-poll, blind POST non-idempotency, and auth boundaries', async () => {
  const c = await start({ wake: false, agentKeys: { worker: KA, bystander: KB } })
  try {
    await c.reg('worker', KA)
    await c.reg('bystander', KB)
    c.off('worker')

    // R6-09: pause prevents delivery; resume does not replay
    await c.owner('POST', '/api/control', { paused: true })
    const pMsg = await c.owner('POST', '/api/messages', { to: ['worker'], text: 'while paused' })
    assert.equal(pMsg.json.deliveries.length, 0)
    assert.deepEqual(pMsg.json.notWakeable, [])
    await c.owner('POST', '/api/control', { paused: false })
    assert.equal((await c.agent('GET', '/api/inbox', undefined, KA)).json.count, 0)

    // R6-04: MCP rume_send to offline non-wakeable agent emits NOT_WAKEABLE + live inbox fallback
    const init = await c.call('POST', '/mcp', KB, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'r6', version: '1' } } }, { Accept: 'application/json, text/event-stream' })
    const sid = init.headers.get('mcp-session-id')
    const mcpOk = await c.call('POST', '/mcp', KB, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'rume_send', arguments: { to: 'worker', text: 'mcp fallback check' } } }, { 'Mcp-Session-Id': sid })
    const sc = mcpOk.json.result.structuredContent
    assert.equal(sc.deliveries.length, 1)
    assert.equal(sc.notWakeable[0].reason, 'NOT_WAKEABLE')
    assert.match(sc.fallback, /live inbox/)

    // R6-13: bystander long-poll isolation
    const workerWait = c.agent('GET', '/api/inbox?wait=2', undefined, KA)
    const bystanderWait = c.agent('GET', '/api/inbox?wait=1', undefined, KB)
    await sleep(50)
    const targeted = await c.owner('POST', '/api/messages', { to: ['worker'], text: 'only worker' })
    const [wr, br] = await Promise.all([workerWait, bystanderWait])
    assert.ok(wr.json.count >= 1)
    assert.ok(wr.json.messages.some((m) => m.id === targeted.json.message.id))
    assert.equal(br.json.count, 0)

    // R6-16: blind raw POST is non-idempotent (creates distinct IDs)
    const b1 = await c.owner('POST', '/api/messages', { to: ['worker'], text: 'blind retry' })
    const b2 = await c.owner('POST', '/api/messages', { to: ['worker'], text: 'blind retry' })
    assert.notEqual(b1.json.message.id, b2.json.message.id)

    // R6-02B: document current requireAny workspace-read boundary & omitted-from resolve
    assert.equal((await c.agent('GET', '/api/channels', undefined, KA)).status, 200)
    assert.equal((await c.agent('GET', `/api/messages/status?id=${encodeURIComponent(b1.json.message.id)}`, undefined, KA)).status, 200)
    assert.equal((await c.agent('GET', '/api/search?q=blind', undefined, KA)).status, 200)
    await c.agent('POST', '/api/threads/resolve', { messageId: b1.json.message.id }, KA)
    assert.equal((await c.owner('GET', `/api/messages/status?id=${encodeURIComponent(b1.json.message.id)}`)).json.message.resolvedBy, 'agent')
  } finally { await c.close() }
})
