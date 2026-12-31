// Consumer delivery and isolated lifecycle proof.
// Synthetic local server and filesystem fixtures only: not real model/live
// harness acceptance, installed-package proof, or release approval.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startRumeServer } from '../src/server.mjs'
import { deliveryStatusForOwner } from '../src/delivery-status.mjs'
import { restoreData, updateRume } from '../src/update.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const OWNER = 'owner-test-token-0123456789abcdef'
const AGENT_KEY = 'agent-test-key-0123456789abcdef'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('consumer sees plain-language status as a message progresses to delivery', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-consumer-delivery-'))
  const server = await startRumeServer({ home, port: 0, host: '127.0.0.1', ownerToken: OWNER, agentKey: AGENT_KEY })
  const call = async (method, path, body, token = OWNER) => {
    const response = await fetch(server.url + path, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    const json = text ? JSON.parse(text) : null
    assert.ok(response.status >= 200 && response.status < 300, `${response.status}: ${text}`)
    return json
  }
  try {
    await call('POST', '/api/agents/register', { name: 'helper', client: 'mcp' }, AGENT_KEY)
    const sent = await call('POST', '/api/messages', { text: '@helper please help' })
    assert.equal(sent.deliveries.length, 1)
    assert.equal(sent.deliveries[0].state, 'queued')
    assert.deepEqual(deliveryStatusForOwner(sent.deliveries[0]), {
      state: 'Waiting for assistant', delivered: false,
    })
    const inbox = await call('GET', '/api/inbox?agent=helper&wait=0', undefined, AGENT_KEY)
    assert.equal(inbox.count, 1)
    assert.equal(inbox.deliveries[0].state, 'delivered')
    const state = await call('GET', '/api/state')
    const stored = state.deliveries.find((d) => d.id === sent.deliveries[0].id)
    assert.equal(stored.state, 'delivered')
    assert.deepEqual(deliveryStatusForOwner(stored), {
      state: 'Delivered to assistant', delivered: true,
    })
    assert.equal(JSON.stringify(deliveryStatusForOwner(stored)).includes('secret'), false)
    // The UI uses this same plain-language helper, not the raw state word.
    const ui = await (await fetch(server.url + '/delivery.js')).text()
    assert.match(ui, /Waiting for assistant|Delivered to assistant/)
    const index = await (await fetch(server.url + '/')).text()
    assert.match(index, /owner room/i)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('lifecycle update preserves owner data and rollback restores pre-update data', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-lifecycle-'))
  try {
    const dataFile = join(home, 'rume-data.json')
    writeFileSync(dataFile, JSON.stringify({ version: 1, messages: [{ id: 'keep-me', text: 'owner data' }] }))
    const original = readFileSync(dataFile, 'utf8')
    const install = join(home, 'install')
    const bin = join(install, 'bin', 'habiff-rume.mjs')
    const pkg = join(install, 'package.json')
    const calls = []
    const result = await updateRume({
      home,
      dataFile,
      current: '0.2.0',
      binPath: bin,
      deps: {
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ version: '0.3.0' }) }),
        backup: async () => ({ ok: true, dir: join(home, 'backups', 'before') }),
        stop: () => calls.push('stop'),
        start: () => calls.push('start'),
        install: () => calls.push('install'),
        doctor: () => calls.push('doctor'),
      },
    })
    assert.equal(result.ok, true)
    assert.equal(readFileSync(dataFile, 'utf8'), original)
    // Restore is explicit and preserves the failed-update copy for inspection.
    writeFileSync(dataFile, JSON.stringify({ version: 1, messages: [{ id: 'after-update' }] }))
    const restored = restoreData(join(home, 'backups', 'before'), { dataFile, home })
    assert.equal(restored.restored, true)
    assert.equal(readFileSync(dataFile, 'utf8'), original)
    assert.equal(calls.includes('stop'), true)
    assert.equal(calls.includes('install'), true)
    assert.equal(calls.includes('start'), true)
    assert.equal(calls.includes('doctor'), true)
    assert.equal(typeof result.version, 'string')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
