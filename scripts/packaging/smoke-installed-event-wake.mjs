// Installed-package event-wake acceptance. Run against the unpacked npm
// install, never the source tree. The repository regression file supplies the
// scenarios; only its four relative module imports are redirected to the
// installed artifact so every server/harness import resolves there.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const installed = process.env.RUME_INSTALLED_PACKAGE
assert.ok(installed, 'RUME_INSTALLED_PACKAGE must point at the installed habiff-rume package')
const packageRoot = resolve(installed)
const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
assert.equal(pkg.name, 'habiff-rume')
for (const file of [
  'src/server.mjs',
  'src/harness.mjs',
  'src/harness-event-wake.mjs',
  'src/harness-callback-adapter.mjs',
]) {
  assert.ok(existsSync(join(packageRoot, file)), `Installed package is missing ${file}`)
}

const here = dirname(fileURLToPath(import.meta.url))
const scenarioRoot = process.env.RUME_EVENT_WAKE_SCENARIO
  || resolve(here, '../../packages/rume/test/harness-event-wake.test.mjs')
const source = readFileSync(scenarioRoot, 'utf8')
const sourceSha256 = createHash('sha256').update(source).digest('hex')
if (process.env.RUME_EXPECTED_EVENT_WAKE_TEST_SHA256) {
  assert.equal(sourceSha256, process.env.RUME_EXPECTED_EVENT_WAKE_TEST_SHA256)
}
const relativeImport = "from '../src/"
assert.ok(source.includes(relativeImport), 'Expected source test imports were not found')
const installedImport = `from '${pathToFileURL(join(packageRoot, 'src')).href}/`
const redirected = source.replaceAll(relativeImport, installedImport)
assert.ok(!redirected.includes(relativeImport), 'A source-tree import survived redirection')

const work = mkdtempSync(join(tmpdir(), 'rume-installed-event-wake-'))
const testFile = join(work, 'harness-event-wake.installed.test.mjs')
writeFileSync(testFile, redirected)
let result
try {
  result = spawnSync(process.execPath, ['--test', testFile], {
    stdio: 'inherit',
    env: { ...process.env, NO_COLOR: '1' },
  })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `Installed event-wake tests exited ${result.status ?? result.signal}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
console.log(JSON.stringify({
  ok: true,
  installedPackage: packageRoot,
  version: pkg.version,
  scenario: scenarioRoot,
  scenarioSha256: sourceSha256,
  suite: 'harness-event-wake',
  status: 'passed',
}))
