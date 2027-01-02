// Real launcher/process lifecycle regression. Synthetic webview host only.
// No browser, native GUI, customer data, provider, or release claim.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const CLI = fileURLToPath(new URL('../bin/habiff-rume.mjs', import.meta.url))
const ADAPTER = fileURLToPath(new URL('./fixtures/lifecycle-webview-adapter.mjs', import.meta.url))
const SERVE = fileURLToPath(new URL('../src/serve.mjs', import.meta.url))
const NODE = process.env.HABIFF_RUME_NODE || process.execPath

async function waitFor(predicate, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs
  let last
  while (Date.now() < deadline) {
    try {
      last = await predicate()
      if (last) return last
    } catch (error) { last = error }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw last instanceof Error ? last : new Error('Timed out waiting for condition.')
}

function isAlive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

function spawnDesktop(home, port, label) {
  const hostPidFile = join(home, `host-${label}.pid`)
  const env = {
    PATH: process.env.PATH || '',
    LANG: process.env.LANG || 'C.UTF-8',
    TMPDIR: process.env.TMPDIR || tmpdir(),
    HOME: home,
    HABIFF_RUME_HOME: home,
    HABIFF_RUME_PORT: String(port),
    HABIFF_RUME_NODE: NODE,
    HABIFF_RUME_WEBVIEW_ADAPTER: ADAPTER,
    HABIFF_RUME_LIFECYCLE_HOST_PID_FILE: hostPidFile,
    HABIFF_RUME_DESKTOP_DEBUG: '1',
    NO_COLOR: '1',
  }
  for (const key of ['NODE_TEST_CONTEXT', 'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE', 'NODE_UNIQUE_ID']) delete env[key]
  const installedBin = process.env.HABIFF_RUME_BIN
  const child = installedBin
    ? spawn(installedBin, ['desktop', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(NODE, [CLI, 'desktop', '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += chunk.toString('utf8') })
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8') })
  return { child, hostPidFile, output: () => ({ stdout, stderr }) }
}

function debugEvents(output) {
  return output.stderr.split('\n').filter(Boolean).map(line => {
    try { return JSON.parse(line) } catch { return null }
  }).filter(Boolean)
}

async function waitForRoom(launched) {
  return waitFor(() => {
    const events = debugEvents(launched.output())
    return events.some(event => event.type === 'room-shown') ? events : null
  })
}

function closeHost(launched) {
  const pid = Number(readFileSync(launched.hostPidFile, 'utf8'))
  assert.ok(pid > 0)
  process.kill(pid, 'SIGTERM')
  return pid
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return
  child.kill('SIGKILL')
  await waitFor(() => child.exitCode !== null ? true : null, 2000).catch(() => {})
}

async function cleanupLaunched(launched) {
  if (!launched) return
  for (const event of debugEvents(launched.output())) {
    if (event.pid && isAlive(event.pid)) {
      try { process.kill(event.pid, 'SIGKILL') } catch { /* already gone */ }
    }
  }
  try {
    const hostPid = Number(readFileSync(launched.hostPidFile, 'utf8'))
    if (isAlive(hostPid)) process.kill(hostPid, 'SIGKILL')
  } catch { /* no host */ }
  await stopChild(launched.child)
}

test('desktop launcher starts the real service and window close stops owned processes', async t => {
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-process-'))
  const port = 41000 + Math.floor(Math.random() * 1000)
  const launched = spawnDesktop(home, port, 'owned')
  t.after(async () => {
    await cleanupLaunched(launched)
    rmSync(home, { recursive: true, force: true })
  })

  const events = await waitForRoom(launched)
  const ready = events.find(event => event.type === 'service-ready')
  assert.ok(ready?.pid > 0)
  assert.equal(isAlive(ready.pid), true)
  assert.ok(events.some(event => event.type === 'service-starting'))
  assert.ok(events.some(event => event.type === 'room-shown'))
  assert.doesNotMatch(launched.output().stderr, /example\.com/)

  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'))
  const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()
  assert.ok(health.instanceId)
  assert.equal(config.port, port)

  const hostPid = closeHost(launched)
  let exit
  try {
    exit = await waitFor(() => {
      if (launched.child.exitCode !== null) return { code: launched.child.exitCode }
      if (launched.child.signalCode) throw new Error(`Launcher signal ${launched.child.signalCode}:\n${launched.output().stderr}`)
      return null
    }, 7000)
  } catch (error) {
    throw new Error(`${error.message}\nstdout=${launched.output().stdout}\nstderr=${launched.output().stderr}\nhostPid=${hostPid}\nservicePid=${ready.pid}\nlauncherPid=${launched.child.pid}`)
  }
  assert.equal(exit.code, 0)
  assert.equal(isAlive(hostPid), false)
  assert.equal(isAlive(ready.pid), false)
  assert.ok(debugEvents(launched.output()).some(event => event.type === 'stopping'))
  assert.ok(debugEvents(launched.output()).some(event => event.type === 'stopped'))
  await waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(300) })
      return response.ok ? null : true
    } catch { return true }
  })
})

test('desktop launcher reuses its verified service and close leaves that service running', async t => {
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-reuse-'))
  const port = 42000 + Math.floor(Math.random() * 1000)
  const owner = spawn(NODE, [SERVE, '--port', String(port), '--host', '127.0.0.1'], {
    env: {
      ...process.env,
      HOME: home,
      HABIFF_RUME_HOME: home,
      HABIFF_RUME_PORT: String(port),
      HABIFF_RUME_OWNER_TOKEN: 'independent-owner-token',
      HABIFF_RUME_AGENT_KEY: 'independent-agent-key',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  })
  let launched = null
  t.after(async () => {
    await cleanupLaunched(launched)
    await stopChild(owner)
    rmSync(home, { recursive: true, force: true })
  })
  await waitFor(async () => {
    try {
      if (owner.exitCode !== null) throw new Error('Owner service exited before desktop launch.')
      const configPath = join(home, 'config.json')
      const config = JSON.parse(readFileSync(configPath, 'utf8'))
      if (config.ownerToken !== 'independent-owner-token') return null
      const response = await fetch(`http://127.0.0.1:${port}/api/health`)
      const health = await response.json()
      return health?.ok && health.service === 'habiff-rume' ? health : null
    } catch (error) {
      if (/exited/.test(error.message)) throw error
      return false
    }
  })
  launched = spawnDesktop(home, port, 'reused')
  const events = await waitForRoom(launched)
  assert.ok(events.some(event => event.type === 'service-reused'), JSON.stringify({
    stdout: launched.output().stdout,
    stderr: launched.output().stderr,
    events,
  }, null, 2))
  assert.equal(events.some(event => event.type === 'service-starting'), false)
  const servicePid = owner.pid
  assert.equal(isAlive(servicePid), true)

  closeHost(launched)
  const exit = await waitFor(() => launched.child.exitCode !== null ? { code: launched.child.exitCode } : null)
  assert.equal(exit.code, 0)
  assert.equal(isAlive(servicePid), true)
  const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()
  assert.equal(health.ok, true)
})

test('desktop launcher fails closed when a different owner occupies the address', async t => {
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-foreign-'))
  const foreignHome = mkdtempSync(join(tmpdir(), 'rume-desktop-foreign-home-'))
  const port = 43000 + Math.floor(Math.random() * 1000)
  const owner = spawn(NODE, [SERVE, '--port', String(port), '--host', '127.0.0.1'], {
    env: {
      ...process.env,
      HOME: foreignHome,
      HABIFF_RUME_HOME: foreignHome,
      HABIFF_RUME_PORT: String(port),
      HABIFF_RUME_OWNER_TOKEN: 'foreign-owner-token',
      HABIFF_RUME_AGENT_KEY: 'foreign-agent-key',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  })
  let launched = null
  t.after(async () => {
    await cleanupLaunched(launched)
    await stopChild(owner)
    rmSync(home, { recursive: true, force: true })
    rmSync(foreignHome, { recursive: true, force: true })
  })
  await waitFor(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`)
      return (await response.json())?.ok
    } catch { return false }
  })
  launched = spawnDesktop(home, port, 'foreign')
  const exit = await waitFor(() => launched.child.exitCode !== null ? launched.child.exitCode : null)
  assert.notEqual(exit, 0)
  assert.match(launched.output().stderr, /cannot verify it/)
  const health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()
  assert.equal(health.ok, true)
})