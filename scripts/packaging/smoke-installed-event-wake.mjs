import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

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

const primaryScenario = resolve(
  process.env.RUME_EVENT_WAKE_SCENARIO || 'packages/rume/test/harness-event-wake.test.mjs',
)
const scenarioFiles = [
  primaryScenario,
  join(dirname(primaryScenario), 'harness-event-wake-session.test.mjs'),
]
const work = mkdtempSync(join(tmpdir(), 'rume-installed-event-wake-'))
const results = []
try {
  for (const scenarioRoot of scenarioFiles) {
    assert.ok(existsSync(scenarioRoot), `Missing event-wake scenario: ${scenarioRoot}`)
    const source = readFileSync(scenarioRoot, 'utf8')
    const sourceSha256 = createHash('sha256').update(source).digest('hex')
    if (scenarioRoot === primaryScenario && process.env.RUME_EXPECTED_EVENT_WAKE_TEST_SHA256) {
      assert.equal(sourceSha256, process.env.RUME_EXPECTED_EVENT_WAKE_TEST_SHA256)
    }
    const relativeImport = "from '../src/"
    assert.ok(source.includes(relativeImport), 'Expected source test imports were not found')
    const installedImport = `from '${pathToFileURL(join(packageRoot, 'src')).href}/`
    const redirected = source.replaceAll(relativeImport, installedImport)
    assert.ok(!redirected.includes(relativeImport), 'A source-tree import survived redirection')

    const testFile = join(work, `${results.length}-${scenarioRoot.split('/').pop()}`)
    writeFileSync(testFile, redirected)
    const result = spawnSync(process.execPath, ['--test', testFile], {
      stdio: 'inherit',
      env: { ...process.env, NO_COLOR: '1' },
    })
    if (result.error) throw result.error
    assert.equal(result.status, 0, `Installed event-wake tests exited ${result.status ?? result.signal}`)
    results.push({ scenario: scenarioRoot, scenarioSha256: sourceSha256, status: 'passed' })
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
console.log(JSON.stringify({
  ok: true,
  installedPackage: packageRoot,
  version: pkg.version,
  suite: 'harness-event-wake',
  scenarios: results,
  status: 'passed',
}))
