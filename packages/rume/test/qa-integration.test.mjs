import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { resolveQaConnector } from '../src/qa-mode.mjs'
import { startRumeServer } from '../src/server.mjs'

test('external synthetic fixture connects through the real server read-only', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rume-qa-integration-'))
  const profile = join(root, 'RumePreview')
  const home = join(profile, 'data')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(root, '.rume-qa'), 'synthetic')
  const token = crypto.randomUUID()
  writeFileSync(join(root, 'agent-mail-token'), token)
  const fixturePath = fileURLToPath(new URL('../../../scripts/packaging/windows/test-fixtures/agent-mail-fixture.mjs', import.meta.url))
  const fixture = spawn(process.execPath, [fixturePath], {
    env: { ...process.env, HABIFF_RUME_QA: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => fixture.kill('SIGTERM'))
  let output = ''
  fixture.stdout.on('data', chunk => { output += chunk })
  let server
  t.after(async () => { await server?.close(); rmSync(root, { recursive: true, force: true }) })
  let url = ''
  for (let i = 0; i < 100; i++) {
    try { url = JSON.parse(output).url; if (url) break } catch {}
    await delay(30)
  }
  assert.ok(url, 'fixture did not start')
  writeFileSync(join(root, 'agent-mail-origin'), url)
  const env = { RUME_REQUIRE_FIXTURE: '1', HABIFF_RUME_QA: root, HABIFF_RUME_PROFILE: profile }
  const connector = resolveQaConnector(env, { home, profile })
  assert.deepEqual(connector, { syntheticOrigin: url })
  const ownerToken = crypto.randomUUID()
  server = await startRumeServer({
    home, host: '127.0.0.1', port: 0, ownerToken, agentKey: crypto.randomUUID(),
    env, wake: false, updateCheck: false, fleetConnector: connector,
  })
  const post = body => fetch(server.url + '/api/connector', {
    method: 'POST',
    headers: { authorization: `Bearer ${ownerToken}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const info = await (await post({ action: 'info' })).json()
  assert.deepEqual(info, {
    service: 'synthetic', endpoint: url, projectKey: '/opt/agent-mail/habiff-fleet',
    requiresAuthorization: true, messageBodiesRead: false, readOnly: true,
  })
  const response = await post({ action: 'check', endpoint: url, projectKey: info.projectKey, token, identity: 'rakazo-rume', agent: 'rakazo-rume' })
  const text = await response.text()
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(text), {
    ok: true, identity: 'rakazo-rume', service: 'synthetic', mailCount: 1,
    messageBodyRead: false, unreadCount: 1,
  })
  assert.ok(!text.includes(token))
  assert.ok(!text.includes('synthetic subject'))
  assert.ok(!text.includes('synthetic body'))
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'agent-mail-receipt.json'), 'utf8')), {
    calls: 1, tool: 'fetch_inbox', agent: 'rakazo-rume', includeBodies: false, markRead: false,
  })
  assert.ok(!readFileSync(join(home, 'rume-data.json'), 'utf8').includes(token))
  fixture.kill('SIGTERM')
  await Promise.race([once(fixture, 'exit'), delay(1000)])
})
