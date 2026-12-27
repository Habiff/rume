#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [manifestArg, phaseArg] = process.argv.slice(2)
assert.ok(manifestArg, 'usage: verify-manifest.mjs <manifest.json> [pre-install|post-install|offline]')
const phase = phaseArg || 'offline'
const expectedManifestSha = process.env.RUME006_MANIFEST_SHA
const expectedSha = process.env.RUME006_SHA
const expectedTree = process.env.RUME006_TREE
assert.match(expectedManifestSha || '', /^[0-9a-f]{64}$/, 'RUME006_MANIFEST_SHA must be 64 lowercase hex')
assert.match(expectedSha || '', /^[0-9a-f]{40}$/, 'RUME006_SHA must be the exact commit')
assert.match(expectedTree || '', /^[0-9a-f]{40}$/, 'RUME006_TREE must be the exact tree')

const manifestPath = resolve(manifestArg)
const manifestBytes = readFileSync(manifestPath)
const manifestSha = createHash('sha256').update(manifestBytes).digest('hex')
assert.equal(manifestSha, expectedManifestSha, 'manifest SHA-256 differs')
const manifest = JSON.parse(manifestBytes.toString('utf8'))
assert.equal(manifest.schema, 'rume006-successor-freeze/v1')
assert.equal(manifest.selfHash, 'excluded-use-RUME006_MANIFEST_SHA')
assert.equal(manifest.candidate?.commit, null, 'committed manifest must not claim its own final commit')
assert.equal(manifest.candidate?.tree, null, 'committed manifest must not claim its own final tree')
assert.equal(manifest.parent?.commit, '87b7aae4065d47b6f0124959eb9eab789f2c8a6f')
assert.equal(manifest.parent?.tree, 'e5fdb81743853c02c021aae2f1351997226e1e3c')
assert.equal(manifest.sourceBase?.commit, '1d9697583273cdb8d34f3f854482ec12a32fcd08')
assert.equal(manifest.sourceBase?.tree, '2181ce3c207d9bb8d9eea62ac71223db7d0f3980')
assert.equal(manifest.base?.commit, '4b186ef4a15b279a742f13fb246256e1456d9f25')
assert.equal(manifest.base?.tree, '2f602376cef6743d4cce441114b9d6d59051f07f')
assert.equal(manifest.packaging?.requireClean, true)

const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
assert.equal(git(['rev-parse', 'HEAD']), expectedSha, 'HEAD differs from exact successor')
assert.equal(git(['rev-parse', 'HEAD^{tree}']), expectedTree, 'tree differs from exact successor')
assert.equal(git(['status', '--porcelain=v1']), '', 'working tree is not clean')
if (phase === 'offline') {
  const actualParent = git(['rev-parse', 'HEAD^'])
  const helper = '87b7aae4065d47b6f0124959eb9eab789f2c8a6f'
  const acceptedChild = '4f0bbc520cf4b103bda6cc4680e5e5a32e729718'
  assert.equal([helper, acceptedChild].includes(actualParent), true, 'actual commit parent differs from reviewed lineage')
  assert.equal(git(['merge-base', helper, 'HEAD']), helper, 'helper is not an ancestor of this successor')
  assert.equal(git(['rev-parse', `${manifest.sourceBase.commit}^{tree}`]), manifest.sourceBase.tree)
} else {
  assert.equal(['pre-install', 'post-install'].includes(phase), true, 'runtime phase must be pre-install or post-install')
}

const required = [
  'package.json',
  'package-lock.json',
  'packages/rume/src/store.mjs',
  'packages/rume/src/server.mjs',
  'packages/rume/src/mcp.mjs',
  'packages/rume/test/delivery.test.mjs',
  'packages/rume/test/rume006-harness.test.mjs',
  'packages/rume/test/rume006-controls.test.mjs',
  'scripts/rume006/rume004.patch',
  'scripts/rume006/run-gate.sh',
  'scripts/rume006/emit-correlation.sh',
  'scripts/rume006/model-manager-boundary.mjs',
  'scripts/rume006/correlation-evidence.mjs',
  'scripts/rume006/verify-correlation.mjs',
  'scripts/rume006/extract-correlation.mjs',
  'scripts/rume006/selftest-correlation-extraction.mjs',
  'scripts/rume006/map-managed-job.mjs',
  'scripts/rume006/pack-evidence.mjs',
  'scripts/rume006/generate-manifest.mjs',
  'scripts/rume006/verify-manifest.mjs',
]
assert.deepEqual(Object.keys(manifest.files).sort(), [...required].sort(), 'manifest file set differs')
assert.equal(Object.hasOwn(manifest.files, 'scripts/rume006/freeze-manifest-v3.json'), false, 'manifest must not hash itself')

const hashes = {}
for (const [file, expected] of Object.entries(manifest.files)) {
  const bytes = readFileSync(resolve(file))
  const sha = createHash('sha256').update(bytes).digest('hex')
  assert.equal(bytes.length, expected.bytes, `${file} byte count differs`)
  assert.equal(sha, expected.sha256, `${file} SHA-256 differs`)
  hashes[file] = sha
}
assert.equal(manifest.files['packages/rume/test/rume006-harness.test.mjs'].sha256, 'd6caff470016a4e2076df6574723b1983e33b7ee2a68a923ce2b6edac243a604')
assert.equal(manifest.files['scripts/rume006/rume004.patch'].sha256, 'a10e8777d14ae2e07d3ebee02a3d591d5fd285d32fbfe8d392e2186fc3d1b472')

const runGate = readFileSync(resolve('scripts/rume006/run-gate.sh'), 'utf8')
const executable = runGate
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))
  .join('\n')
assert.equal(executable.includes('HEAD^'), false, 'run-gate contains an executable parent-history lookup')
assert.equal(executable.includes('source_identity post-install'), true, 'post-install identity check is missing')
assert.equal(executable.includes('requireClean: true'), false, 'run-gate must not inline package logic')
const packEvidence = readFileSync(resolve('scripts/rume006/pack-evidence.mjs'), 'utf8')
assert.equal(packEvidence.includes('requireClean: true'), true, 'pack evidence must require clean source')

console.log(
  `IDENTITY phase=${phase} head=${expectedSha} tree=${expectedTree} manifest=${manifestSha} files=${Object.keys(hashes).length} clean=true`,
)
