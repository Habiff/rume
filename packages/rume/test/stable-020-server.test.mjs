// Cross-version server compatibility: actual 0.2.0 source from public tag
// v0.2.0 -> current source -> 0.2.0. Synthetic chat only; no release feed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { RumeClient as CurrentClient } from '../src/client.mjs'
import { RumeClient as Stable020Client } from '../../../scripts/packaging/windows/test-fixtures/stable-0.2.0-source/server/src/client.mjs'

const OLD_ROOT = fileURLToPath(new URL('../../../scripts/packaging/windows/test-fixtures/stable-0.2.0-source/server', import.meta.url))
const NEW_ROOT = fileURLToPath(new URL('../', import.meta.url))

test('real 0.2.0 server -> current -> 0.2.0 preserves credentials/messages, reply, no replay', { timeout: 30000 }, async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-stable-server-'))
  mkdirSync(home, { recursive: true })
  const port = 45000 + Math.floor(Math.random() * 1000)
  const running = new Set()
  let stderr = ''

  function clientFor(version, port, config) {
    const C = version === '0.2.0' ? Stable020Client : CurrentClient
    return new C({ url: `http://127.0.0.1:${port}`, ...config })
  }

  async function start(root, expectedVersion) {
    stderr = ''
    const child = spawn(process.execPath, [join(root, 'src', 'serve.mjs'), '--port', String(port), '--host', '127.0.0.1'], {
      env: { ...process.env, HABIFF_RUME_HOME: home, HABIFF_RUME_PORT: String(port), HABIFF_RUME_HOST: '127.0.0.1', HABIFF_RUME_UPDATE_CHECK: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    running.add(child)
    child.once('exit', () => { running.delete(child) })
    child.stderr.on('data', chunk => { stderr += chunk })
    let exited = null
    child.once('exit', (code, signal) => { exited = { code, signal } })
    let lastError = null
    // Do not read config.json while the old server is starting. Its
    // ensureConfig() atomically renames config.json.<pid>.tmp over
    // config.json; a concurrent Windows reader can make that replacement
    // fail with EPERM. Health is only reachable after that write finishes.
    for (let i = 0; i < 200; i++) {
      let health = null
      try {
        health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()
      } catch (error) {
        lastError = error
      }
      if (health?.ok) {
        assert.equal(health.version, expectedVersion)
        const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
        return { config, client: clientFor(expectedVersion, port, config) }
      }
      if (exited) throw new Error(`${expectedVersion} exited before readiness (${exited.code ?? exited.signal}): ${stderr || lastError?.message || 'no health response'}`)
      if (i === 199) throw new Error(`${expectedVersion}: ${stderr || lastError?.message || 'no health response'}`)
      await delay(50)
    }
    throw new Error('server did not start')
  }

  async function stop() {
    const children = [...running]
    running.clear()
    await Promise.all(children.map(async (current) => {
      if (current.exitCode !== null || current.signalCode !== null) return
      const exited = new Promise(resolve => current.once('exit', resolve))
      current.kill('SIGTERM')
      await Promise.race([
        exited,
        delay(5000).then(() => { throw new Error(`server did not exit after SIGTERM: ${stderr}`) }),
      ])
    }))
  }

  async function api(client, path, body, auth = 'owner') {
    return client.request(body ? 'POST' : 'GET', path, { body, auth })
  }

  try {
    let current = await start(OLD_ROOT, '0.2.0')
    const ownerToken = current.config.ownerToken
    const agentKey = current.config.agentKey
    const owner = current.client
    const agent = clientFor('0.2.0', port, { ...current.config, ownerToken: agentKey, agentKey })
    await api(agent, '/api/agents/register', { name: 'legacy-helper' }, 'agent')
    const sent = await api(owner, '/api/messages', {
      text: '@legacy-helper preserve this stable message', to: ['legacy-helper'], channel: 'general', authorRole: 'owner', from: 'owner',
    })
    const oldInbox = await api(agent, '/api/inbox?agent=legacy-helper&wait=0&limit=10', undefined, 'agent')
    assert.equal(oldInbox.count, 1)
    assert.equal(oldInbox.messages[0].id, sent.message.id)
    await stop()

    current = await start(NEW_ROOT, '0.4.1')
    assert.equal(current.config.ownerToken, ownerToken)
    assert.equal(current.config.agentKey, agentKey)
    const post = await api(current.client, '/api/messages', {
      text: '@legacy-helper post-upgrade reconnect check', to: ['legacy-helper'], channel: 'general', authorRole: 'owner', from: 'owner',
    })
    const newAgent = clientFor('0.4.1', port, { ...current.config, ownerToken: agentKey, agentKey })
    const newInbox = await api(newAgent, '/api/inbox?agent=legacy-helper&wait=0&limit=10', undefined, 'agent')
    assert.equal(newInbox.count, 1)
    assert.equal(newInbox.messages[0].id, post.message.id)
    const reply = await api(newAgent, '/api/messages', { from: 'legacy-helper', replyTo: newInbox.messages[0].id, text: 'post-upgrade reply received' }, 'agent')
    await stop()

    current = await start(NEW_ROOT, '0.4.1')
    const replySearch = await api(current.client, `/api/search?q=${encodeURIComponent('post-upgrade reply received')}`)
    assert.equal(replySearch.results.length, 1)
    assert.equal(replySearch.results[0].id, reply.message.id)
    const replayAgent = clientFor('0.4.1', port, { ...current.config, ownerToken: agentKey, agentKey })
    const replay = await api(replayAgent, '/api/inbox?agent=legacy-helper&wait=0&limit=10', undefined, 'agent')
    assert.equal(replay.count, 0)
    await stop()

    current = await start(OLD_ROOT, '0.2.0')
    assert.equal(current.config.ownerToken, ownerToken)
    assert.equal(current.config.agentKey, agentKey)
    for (const text of ['post-upgrade reply received', 'preserve this stable message']) {
      const result = await api(current.client, `/api/search?q=${encodeURIComponent(text)}`)
      assert.equal(result.results.length, 1)
    }
  } finally {
    await stop()
    rmSync(home, { recursive: true, force: true })
  }
})
