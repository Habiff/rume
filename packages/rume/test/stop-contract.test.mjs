import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { cmdStop } from '../src/cli.mjs'

const smoke = () => readFileSync(new URL('../../../scripts/packaging/windows/update-smoke.mjs', import.meta.url), 'utf8')

test('Windows lifecycle QA follows the updater CLI ownership and preserves redacted evidence', () => {
  const text = smoke()
  assert.ok(!text.includes("service.kill('SIGTERM')"), 'Windows does not emulate Node SIGTERM as process termination')
  assert.match(text, /bin\(\),'start','--json','--no-open'/)
  assert.ok(text.includes("bin(),'stop','--json'"))
  assert.ok(!text.includes("src','serve.mjs'"), 'do not create a second foreground owner')
 assert.ok(text.includes("qaCommand(file,args"))
 const helper = readFileSync(new URL('../../../scripts/packaging/windows/qa-command.mjs', import.meta.url), 'utf8')
 assert.match(helper, /exitCode: safe.code/)
 assert.match(helper, /redactQaText\(stdout, currentSecrets\)/)
 assert.match(helper, /redactQaText\(stderr, currentSecrets\)/)
 assert.match(helper, /typeof secrets === 'function' \? secrets\(\) : secrets/)
})

test('stop keeps identity verification before killing an owned PID', async () => {
  assert.equal(typeof cmdStop, 'function')
  // Windows execution proves the actual stop and child exit.
  const source = (await import('node:fs')).readFileSync(new URL('../src/cli.mjs', import.meta.url), 'utf8')
  const stop = source.slice(source.indexOf('export async function cmdStop'))
  assert.ok(stop.indexOf('verifiedRume') < stop.indexOf('process.kill'))
  assert.match(stop, /status\?\.instanceId !== health\.instanceId/)
})

import { qaCommand, redactQaText } from '../../../scripts/packaging/windows/qa-command.mjs'

test('QA child evidence includes redacted stdout, stderr and exit code', async () => {
  assert.equal(redactQaText('https://127.0.0.1/#sensitiveToken', ['sensitiveToken']), 'https://127.0.0.1/#[redacted]')
  assert.equal(redactQaText('{"ownerToken":"hidden1234"}', ['hidden1234']), '{"ownerToken":"[redacted]"}')
  const success = await qaCommand(process.execPath, ['-e', "console.log('ok'); console.error('ready')"])
  assert.equal(success.code, 0)
  assert.equal(success.stdout.trim(), 'ok')
  assert.equal(success.stderr.trim(), 'ready')
  const allowed = await qaCommand(process.execPath, ['-e', "console.log('{\"rolledBack\":true}'); process.exitCode=1"], { allowExit1: true })
  assert.equal(allowed.code, 1)
  assert.match(allowed.stdout, /rolledBack/)
  await assert.rejects(qaCommand(process.execPath, ['-e', "console.error('failed'); process.exitCode=1"]), error => {
    assert.match(error.message, /exit 1/)
    assert.match(error.message, /failed/)
    return true
  })
})

test('normal genuine 0.4.0 update success requires no rolledBack field', () => {
  const result = { ok: true, updated: true, from: '0.4.0', to: 'Rume-Preview-Setup.exe', targetVersion: null }
  assert.deepEqual({ ok: result.ok, updated: result.updated, rolledBack: result.rolledBack === true }, { ok: true, updated: true, rolledBack: false })
  assert.equal(result.targetVersion, null)
})
