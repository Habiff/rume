// Start the QA-only loopback MCP outside every installed app, then publish
// its origin in the isolated QA root. This module is never staged for users.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { ROOT } from '../common.mjs'

export async function startQaLoopback(root) {
  // The QA server never launches unless the explicit synthetic marker exists.
  // Keep the fixture credential only in the disposable external QA root.
  writeFileSync(join(root, 'agent-mail-token'), randomBytes(32).toString('hex'), { mode: 0o600 })
  const fixture = spawn(process.execPath, [join(ROOT, 'scripts', 'packaging', 'windows', 'test-fixtures', 'agent-mail-fixture.mjs')], {
    cwd: root,
    env: { ...process.env, HABIFF_RUME_QA: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  let errors = ''
  fixture.stdout.on('data', chunk => { output += chunk })
  fixture.stderr.on('data', chunk => { errors += chunk })
  let origin
  for (let i = 0; i < 100; i++) {
    if (fixture.exitCode !== null) throw new Error(`Synthetic loopback MCP exited: ${errors}`)
    try { origin = JSON.parse(output).url; if (origin) break } catch {}
    await delay(50)
  }
  const url = new URL(origin || '')
  assert.equal(url.protocol, 'http:')
  assert.equal(url.hostname, '127.0.0.1')
  assert.match(url.pathname, /^\/mcp\/?$/)
  writeFileSync(join(root, 'agent-mail-origin'), url.href)
  return {
    origin: url.href,
    async close() {
      if (fixture.exitCode !== null || fixture.signalCode !== null) return
      const exited = once(fixture, 'exit')
      fixture.kill('SIGTERM')
      let timer
      try {
        await Promise.race([exited, new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Synthetic loopback MCP did not exit')), 5000)
        })])
      } finally {
        clearTimeout(timer)
        if (fixture.exitCode === null && fixture.signalCode === null) fixture.kill('SIGKILL')
      }
      fixture.stdout?.destroy()
    },
  }
}
