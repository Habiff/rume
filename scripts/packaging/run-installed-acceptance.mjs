// Managed installed-package acceptance orchestrator. This intentionally keeps
// shell variables out of Buildkite YAML: Buildkite interpolates `$NAME` before
// the script runs. The actual test payload lives in the two smoke scripts.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { packNpmPackage } from './common.mjs'

const expectedCommit = process.env.RUME_EXPECTED_COMMIT || ''
assert.match(expectedCommit, /^[0-9a-f]{40}$/, 'RUME_EXPECTED_COMMIT must be a full commit SHA')
const expectedTree = process.env.RUME_EXPECTED_TREE || ''
if (expectedTree) assert.match(expectedTree, /^[0-9a-f]{40}$/)
const expectedVersion = process.env.RUME_EXPECTED_VERSION || '0.4.0'
const port = process.env.RUME_ACCEPTANCE_PORT || '43177'

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: process.env,
    ...options,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited ${result.status ?? result.signal}`)
  }
  return result
}

function output(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8', env: process.env })
  if (result.error) throw result.error
  assert.equal(result.status, 0, `${command} ${args.join(' ')}: ${result.stderr}`)
  return result.stdout.trim()
}

const head = output('git', ['rev-parse', 'HEAD'])
const tree = output('git', ['rev-parse', 'HEAD^{tree}'])
assert.equal(head, expectedCommit, 'Checkout commit does not match requested commit')
if (expectedTree) assert.equal(tree, expectedTree, 'Checkout tree does not match requested tree')
console.log(JSON.stringify({ source: { head, tree } }))

run('node', ['--version'])
run('npm', ['--version'])
run('npm', ['test'])

const packed = await packNpmPackage('dist-package', { requireClean: true })
assert.equal(packed.metadata.commit, head, 'Package metadata commit mismatch')
assert.equal(packed.metadata.tree, tree, 'Package metadata tree mismatch')
assert.equal(packed.metadata.dirty, false)
assert.equal(packed.metadata.versionMatches, true)
assert.equal(packed.metadata.version, expectedVersion)
const tarball = packed.stable
const tarballBytes = readFileSync(tarball)
const tarballSha256 = createHash('sha256').update(tarballBytes).digest('hex')
assert.equal(tarballSha256.length, 64)
console.log('TARBALL_SHA256=' + tarballSha256)
console.log('TARBALL_SIZE=' + tarballBytes.length)
console.log('PACK_METADATA=' + JSON.stringify(packed.metadata))

const work = mkdtempSync(join(tmpdir(), 'rume-installed-acceptance-'))
try {
  const prefix = join(work, 'prefix')
  const home = join(work, 'home')
  run('mkdir', ['-p', prefix, home])
  run('npm', ['install', '-g', '--prefix', prefix, tarball])
  const globalRoot = output('npm', ['root', '-g', '--prefix', prefix])
  const installedPackage = join(globalRoot, 'habiff-rume')
  const bin = process.platform === 'win32'
    ? join(prefix, 'habiff-rume.cmd')
    : join(prefix, 'bin', 'habiff-rume')
  assert.ok(existsSync(bin), `Installed launcher missing: ${bin}`)
  assert.ok(existsSync(join(installedPackage, 'src', 'harness-event-wake.mjs')))
  const version = output(bin, ['--version'])
  assert.equal(version, expectedVersion)

  run('node', ['scripts/packaging/smoke-installed.mjs'], {
    env: {
      ...process.env,
      RUME_TEST_BIN: bin,
      RUME_TEST_HOME: home,
      RUME_TEST_PORT: port,
      RUME_TEST_LABEL: 'installed-npm',
      RUME_TEST_INSTALL_KIND: 'npm',
      RUME_TEST_NPM_PREFIX: prefix,
      RUME_TEST_UPDATE_PLAN: '1',
      RUME_TEST_VERSION: expectedVersion,
      RUME_TEST_UPDATE_MODULE: pathToFileURL(join(installedPackage, 'src', 'update.mjs')).href,
    },
  })
  run('node', ['scripts/packaging/smoke-installed-event-wake.mjs'], {
    env: {
      ...process.env,
      RUME_INSTALLED_PACKAGE: installedPackage,
      RUME_EVENT_WAKE_SCENARIO: resolve('packages/rume/test/harness-event-wake.test.mjs'),
      RUME_EXPECTED_EVENT_WAKE_TEST_SHA256: process.env.RUME_EXPECTED_EVENT_WAKE_TEST_SHA256 || '',
    },
  })

  const verified = JSON.parse(readFileSync(join(home, 'installed-npm-verified.json'), 'utf8'))
  console.log('INSTALLED_ACCEPTANCE=' + JSON.stringify({
    ok: true,
    source: { commit: head, tree },
    package: {
      name: 'habiff-rume',
      version: expectedVersion,
      tarball: resolve(tarball),
      sha256: tarballSha256,
      size: tarballBytes.length,
      build: packed.metadata,
    },
    smoke: verified,
    installedEventWake: 'passed',
  }))
} finally {
  rmSync(work, { recursive: true, force: true })
}
