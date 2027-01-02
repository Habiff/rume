import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startRumeServer } from '../src/server.mjs'

test('server close aborts an in-flight connector check', async t => {
  const home = mkdtempSync(join(tmpdir(), 'fleet-close-'))
  let aborted = false
  const fetchImpl = async (url, init) => {
    init.signal.addEventListener('abort', () => { aborted = true }, { once: true })
    await new Promise(resolve => init.signal.addEventListener('abort', resolve, { once: true }))
    throw new DOMException('aborted', 'AbortError')
  }
  const server = await startRumeServer({
    home, host: '127.0.0.1', port: 0,
    ownerToken: 'fleet-close-owner-0123456789',
    agentKey: 'fleet-close-agent-0123456789',
    wake: false, updateCheck: false, env: { RUME_REQUIRE_FIXTURE: '1' },
    fleetConnector: { syntheticOrigin: 'http://127.0.0.1:1/mcp/', fetchImpl, timeoutMs: 30000 },
  })
  t.after(async () => { await server.close(); rmSync(home, { recursive: true, force: true }) })
  const request = fetch(`${server.url}/api/connector`, {
    method: 'POST',
    headers: { authorization: 'Bearer fleet-close-owner-0123456789', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'check', endpoint: 'http://127.0.0.1:1/mcp/', token: 'x', identity: 'rakazo-rume', agent: 'rakazo-rume' }),
  }).catch(() => {})
  await new Promise(resolve => setTimeout(resolve, 150))
  await server.close()
  await request
  assert.equal(aborted, true)
})
