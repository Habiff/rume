import { runInNewContext } from 'node:vm'
// Consumer delivery and isolated lifecycle proof.
// Synthetic local server and filesystem fixtures only: not real model/live
// harness acceptance, installed-package proof, or release approval.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'
import { deliveryStatusForOwner } from '../src/delivery-status.mjs'
import { backupFiles, restoreFiles } from '../src/update.mjs'

const OWNER = 'owner-test-token-0123456789abcdef'
const AGENT_KEY = 'agent-test-key-0123456789abcdef'

test('consumer sees plain-language delivery from the actual owner room', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-consumer-delivery-'))
  const server = await startRumeServer({ home, port: 0, host: '127.0.0.1', ownerToken: OWNER, agentKey: AGENT_KEY })
  const call = async (method, path, body, token = OWNER) => {
    const auth = 'Bearer ' + token
    const response = await fetch(server.url + path, {
      method,
      headers: { authorization: auth, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    const json = text ? JSON.parse(text) : null
    assert.ok(response.status >= 200 && response.status < 300, `${response.status}: ${text}`)
    return json
  }
  try {
    await call('POST', '/api/agents/register', { name: 'helper', project: 'private project', task: 'private task' }, AGENT_KEY)
    const sent = await call('POST', '/api/messages', { text: '@helper please help' })
    assert.equal(sent.deliveries.length, 1)
    assert.equal(sent.deliveries[0].state, 'queued')
    assert.deepEqual(deliveryStatusForOwner(sent.deliveries[0]), {
      state: 'Waiting for assistant', delivered: false, reconnect: false,
    })
    assert.deepEqual(deliveryStatusForOwner({ ...sent.deliveries[0], recipientOnline: false }), {
      state: 'Waiting — assistant offline', delivered: false, reconnect: true,
    })
    const room = await call('GET', '/api/state')
    const uiContext = { API: { state: room }, fmtFull: String, el: (_, attrs, ...children) => children.join('') }
    const script = await (await fetch(server.url + '/app.js')).text()
    runInNewContext(await (await fetch(server.url + '/delivery-status.js')).text(), uiContext)
    for (const name of ['agentByName', 'renderReceipt']) {
      const start = script.indexOf(`function ${name}(`)
      runInNewContext(script.slice(start, script.indexOf('\n}', start) + 2), uiContext)
    }
    const queued = room.deliveries.find(d => d.id === sent.deliveries[0].id)
    assert.equal(queued.state, 'queued')
    assert.equal(room.agents.find(a => a.name === 'helper').wakeable, false)
    assert.match(uiContext.renderReceipt(queued), /Queued.*cannot wake/)
    assert.equal((await fetch(server.url + '/connection-guide.js')).status, 200)
    const inbox = await call('GET', '/api/inbox?agent=helper&wait=0', undefined, AGENT_KEY)
    assert.equal(inbox.count, 1)
    assert.equal(inbox.messages[0].deliveryId, sent.deliveries[0].id)
    const state = await call('GET', '/api/state')
    const stored = state.deliveries.find((d) => d.id === sent.deliveries[0].id)
    assert.equal(stored.state, 'delivered')
    assert.match(uiContext.renderReceipt(stored), /Delivered to assistant/)
    assert.doesNotMatch(uiContext.renderReceipt(stored), /Queued|acknowledged/)
    assert.deepEqual(deliveryStatusForOwner(stored), {
      state: 'Delivered to assistant', delivered: true,
    })
    assert.deepEqual(deliveryStatusForOwner({ ...stored, recipientOnline: false }), {
      state: 'Delivered to assistant', delivered: true,
    })
    assert.equal(JSON.stringify(deliveryStatusForOwner(stored)).includes('private project'), false)
    const helper = await (await fetch(server.url + '/delivery-status.js')).text()
    assert.match(helper, /function deliveryStatusForOwner/)
    const ui = await (await fetch(server.url + '/app.js')).text()
    assert.match(ui, /deliveryStatusForOwner\(\{/)
    assert.match(ui, /recipientOnline: recipient \? recipient\.online : null/)
    assert.match(ui, /label\.reconnect/)
    assert.match(ui, /label\.state/)
    assert.doesNotMatch(ui.match(/function renderReceipt\(delivery\) \{[\s\S]*?\n\}/)?.[0] || '', /delivery\.reason/)
    const index = await (await fetch(server.url + '/')).text()
    assert.match(index, /<script src="\/delivery-status\.js" defer><\/script>[\s\S]*<script src="\/app\.js" defer><\/script>/)
  } finally {
    await server.close()
    rmSync(home, { recursive: true, force: true })
  }
})

test('isolated update backup preserves owner data and restore recovers it', () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-lifecycle-'))
  try {
    const dataFile = join(home, 'rume-data.json')
    const configFile = join(home, 'config.json')
    const wakeFile = join(home, 'wake.json')
    const originalData = JSON.stringify({ version: 1, messages: [{ id: 'keep-me', text: 'private owner message' }] })
    const originalConfig = JSON.stringify({ version: 1, ownerToken: 'fixture-only-not-a-secret' })
    const originalWake = JSON.stringify({ enabled: false })
    writeFileSync(dataFile, originalData)
    writeFileSync(configFile, originalConfig)
    writeFileSync(wakeFile, originalWake)
    const backup = backupFiles({ home, dataFile, now: new Date('2026-12-31T16:00:00Z') })
    assert.deepEqual(backup.saved.map(({ from }) => from).sort(), [configFile, dataFile, wakeFile].sort())
    assert.deepEqual(backup.saved.map(({ to }) => to).sort(), [
      join(backup.dir, 'config.json'), join(backup.dir, 'rume-data.json'), join(backup.dir, 'wake.json'),
    ].sort())
    for (const { from, to } of backup.saved) assert.equal(readFileSync(to, 'utf8'), readFileSync(from, 'utf8'))
    writeFileSync(dataFile, '{"messages":[{"id":"changed-by-update"}]}')
    assert.notEqual(readFileSync(dataFile, 'utf8'), originalData)
    assert.equal(restoreFiles(backup), 3)
    assert.equal(readFileSync(dataFile, 'utf8'), originalData)
    assert.equal(readFileSync(configFile, 'utf8'), originalConfig)
    assert.equal(readFileSync(wakeFile, 'utf8'), originalWake)
    assert.match(readFileSync(join(backup.dir, 'rume-data.json'), 'utf8'), /private owner message/)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
