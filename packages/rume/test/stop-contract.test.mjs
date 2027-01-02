import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cmdStop } from '../src/cli.mjs'

const smoke = () => readFileSync(new URL('../../../scripts/packaging/windows/update-smoke.mjs', import.meta.url), 'utf8')

test('Windows lifecycle QA uses identity-verified stop, not a POSIX signal', () => {
  const text = smoke()
  assert.ok(!text.includes("service.kill('SIGTERM')"), 'Windows does not emulate Node SIGTERM as process termination')
  assert.match(text, /load\('cli'\)/)
  assert.ok(text.includes("cmdStop(['--json'],{home,env})"))
  assert.ok(text.includes("once(service,'exit')"))
})

test('stop keeps identity verification before killing an owned PID', async () => {
  assert.equal(typeof cmdStop, 'function')
  // Windows execution proves the actual stop and child exit.
  const source = (await import('node:fs')).readFileSync(new URL('../src/cli.mjs', import.meta.url), 'utf8')
  const stop = source.slice(source.indexOf('export async function cmdStop'))
  assert.ok(stop.indexOf('verifiedRume') < stop.indexOf('process.kill'))
  assert.match(stop, /status\?\.instanceId !== health\.instanceId/)
})
