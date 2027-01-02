import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { processIsAlive, waitForProcessExit } from '../../../scripts/packaging/windows/process-exit.mjs'

test('process-exit helper recognizes the live test process', () => {
  assert.equal(processIsAlive(process.pid), true)
  assert.equal(processIsAlive(0), false)
  assert.equal(processIsAlive(-1), false)
  assert.equal(processIsAlive(1.5), false)
  assert.equal(processIsAlive(null), false)
})

test('process-exit helper waits for an actual child exit', { timeout: 5000 }, async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 150)'], { stdio: 'ignore' })
  const pid = child.pid
  assert.ok(Number.isInteger(pid) && pid > 0)
  assert.equal(processIsAlive(pid), true)
  assert.equal(await waitForProcessExit(pid), true)
  assert.equal(processIsAlive(pid), false)
})

test('process-exit helper times out while child is still alive', { timeout: 5000 }, async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 5000)'], { stdio: 'ignore' })
  try {
    assert.equal(await waitForProcessExit(child.pid, { timeoutMs: 150, pollMs: 25 }), false)
    assert.equal(processIsAlive(child.pid), true)
  } finally {
    child.kill('SIGKILL')
    await new Promise(resolve => child.once('exit', resolve))
  }
})

test('process-exit helper rejects invalid pids', async () => {
  await assert.rejects(() => waitForProcessExit(0), /invalid pid/)
  await assert.rejects(() => waitForProcessExit(-5), /invalid pid/)
  await assert.rejects(() => waitForProcessExit(undefined), /invalid pid/)
})

test('cross-version fixture reads config only after health and waits for real child exit', () => {
  const file = fileURLToPath(new URL('./stable-020-server.test.mjs', import.meta.url))
  const source = readFileSync(file, 'utf8')
  const healthAt = source.indexOf("health = await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()")
  const healthyBranchAt = source.indexOf('if (health?.ok) {')
  const configAt = source.indexOf("readFileSync(join(home, 'config.json'), 'utf8')")
  assert.ok(healthAt >= 0, 'fixture must poll health')
  assert.ok(healthyBranchAt > healthAt, 'fixture must gate on successful health')
  assert.ok(configAt > healthyBranchAt, 'config must be read only after health succeeds')
  const startAt = source.indexOf('async function start(')
  const stopAt = source.indexOf('async function stop()')
  assert.ok(startAt >= 0 && stopAt > startAt)
  assert.ok(source.slice(stopAt).includes("current.kill('SIGTERM')"))
  assert.ok(source.slice(stopAt).includes("once('exit', resolve)"))
  assert.ok(source.slice(stopAt).includes('did not exit after SIGTERM'))
})

test('native stable smoke waits for the live server pid to exit before transitions', () => {
  const file = fileURLToPath(new URL('../../../scripts/packaging/windows/stable-migration-smoke.mjs', import.meta.url))
  const source = readFileSync(file, 'utf8')
  assert.ok(source.includes("import { waitForProcessExit } from './process-exit.mjs'"))
  assert.ok(source.includes("fetch(`${cfg.url}/api/health`"))
  assert.ok(source.includes('const healthPid = await runningPid()'))
  assert.ok(source.includes('const pid = healthPid || (serverRunning ? serverPid() : null)'))
  const stopAt = source.indexOf('async function stop()')
  const stopBody = source.slice(stopAt, source.indexOf('async function install(', stopAt))
  assert.ok(stopBody.indexOf("await exec(node, [cli, 'stop', '--json'])") < stopBody.indexOf('await waitForPidExit(pid'))
  const installAt = source.indexOf('async function install(')
  assert.ok(source.slice(installAt, source.indexOf('async function uninstall(', installAt)).indexOf('await stop()') >= 0)
})

test('no stale child survives an intentional failure path', { timeout: 5000 }, async () => {
  const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const pid = child.pid
  await delay(100)
  assert.equal(await waitForProcessExit(pid, { timeoutMs: 100 }), false)
  child.kill('SIGKILL')
  assert.equal(await waitForProcessExit(pid, { timeoutMs: 5000 }), true)
})
