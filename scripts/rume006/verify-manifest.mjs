#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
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
assert.equal(manifest.candidate?.predecessor?.commit, 'df0dfb124e9a4fd6487f9589d7d145bdcfbbec0e')
assert.equal(manifest.candidate?.predecessor?.tree, 'd0c00802209407854c78bc6bfbc677b933762ba8')
assert.equal(manifest.candidate?.predecessor?.manifestSha256, '8d6e013c3e3d15f3ea4f572a37c7972dce7cad9e4386822793b8abd28696e841')
assert.equal(manifest.parent?.commit, 'cdb5b8748297bc6a11ecda8dfe445c12cca62bee')
assert.equal(manifest.parent?.tree, '7d48fe691bdf00592c056c6333494530fd99c987')
assert.equal(manifest.sourceBase?.commit, 'cdb5b8748297bc6a11ecda8dfe445c12cca62bee')
assert.equal(manifest.sourceBase?.tree, '7d48fe691bdf00592c056c6333494530fd99c987')
assert.equal(manifest.consolidatedMerge?.commit, '17646e67a5047b0008acbd1e58576faba61aba5c')
assert.equal(manifest.consolidatedMerge?.tree, 'af34b1b9db8377fee3828a4dbe9c3b4b65ba6af6')
assert.equal(manifest.consolidatedMerge?.firstParent, 'cdb5b8748297bc6a11ecda8dfe445c12cca62bee')
assert.equal(manifest.consolidatedMerge?.secondParent, '2c2aebb6b8dbf59bfac25d2ba8fdb10cea12c265')
assert.equal(manifest.base?.commit, '4b186ef4a15b279a742f13fb246256e1456d9f25')
assert.equal(manifest.base?.tree, '2f602376cef6743d4cce441114b9d6d59051f07f')
assert.equal(manifest.packaging?.requireClean, true)

const git = (args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
assert.equal(git(['rev-parse', 'HEAD']), expectedSha, 'HEAD differs from exact successor')
assert.equal(git(['rev-parse', 'HEAD^{tree}']), expectedTree, 'tree differs from exact successor')
assert.equal(git(['status', '--porcelain=v1']), '', 'working tree is not clean')
assert.equal(['pre-install', 'post-install', 'offline'].includes(phase), true, 'phase must be pre-install, post-install, or offline')

const required = [
  'package.json',
  'package-lock.json',
  'packages/rume/src/store.mjs',
  'packages/rume/src/server.mjs',
  'packages/rume/src/mcp.mjs',
  'packages/rume/src/cli.mjs',
  'packages/rume/test/bridge.test.mjs',
  'packages/rume/test/delivery.test.mjs',
  'packages/rume/test/server.test.mjs',
  'packages/rume/test/rume006-harness.test.mjs',
  'packages/rume/test/rume006-controls.test.mjs',
  'docs/architecture.md',
  'docs/usage.md',
  'scripts/rume006/rume004.patch',
  'scripts/rume006/run-gate.sh',
  'scripts/rume006/run-gate-core.sh',
  'scripts/rume006/manager-job-binding.json',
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
  'scripts/rume006/verify-manager-chain.mjs',
]
assert.deepEqual(Object.keys(manifest.files).sort(), [...required].sort(), 'manifest file set differs')
assert.equal(manifest.consolidatedMerge?.firstParent, 'cdb5b8748297bc6a11ecda8dfe445c12cca62bee')
assert.equal(manifest.consolidatedMerge?.secondParent, '2c2aebb6b8dbf59bfac25d2ba8fdb10cea12c265')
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
assert.equal(manifest.sourceIdentity?.final5SourceDeltaPresent, true)
assert.equal(manifest.sourceIdentity?.final5PreservedBlobs, true)
assert.equal(manifest.sourceIdentity?.controlledMergeDeltas, true)
assert.equal(manifest.sourceIdentity?.consolidatedMergeAncestor, '17646e67a5047b0008acbd1e58576faba61aba5c')
assert.equal(manifest.sourceIdentity?.optionalFullHistoryPhase, null)
assert.equal(manifest.sourceIdentity?.supersededManifest?.path, 'scripts/rume006/freeze-manifest-v2.json')
assert.equal(manifest.sourceIdentity?.supersededManifest?.status, 'REMOVED_FROM_FINAL_SUCCESSOR')
assert.equal(manifest.sourceIdentity?.supersededManifest?.actualPredecessor, 'df0dfb124e9a4fd6487f9589d7d145bdcfbbec0e')
assert.equal(manifest.sourceIdentity?.consolidateIntoOneCommit, true)
assert.equal(manifest.sourceIdentity?.movingHelperFragments, false)
assert.equal(manifest.correlationContract?.runIdOverride?.env, 'RUME006_HARNESS_JOB_ID')
assert.equal(manifest.correlationContract?.runIdOverride?.defaultAndCustomProof, true)
const storedV2 = spawnSync('git', ['cat-file', '-e', 'HEAD:scripts/rume006/freeze-manifest-v2.json'], { encoding: 'utf8' })
assert.notEqual(storedV2.status, 0, 'stale freeze-manifest-v2.json must be removed from the final successor')
for (const [file, expected] of Object.entries(manifest.parent.preservedBlobs || {})) {
  assert.equal(hashes[file], expected, `final5 preserved blob differs: ${file}`)
}
for (const [file, delta] of Object.entries(manifest.parent.mergeDeltas || {})) {
  assert.equal(hashes[file], delta.toSha256, `merge delta target differs: ${file}`)
  assert.notEqual(delta.fromSha256, delta.toSha256, `merge delta is a no-op: ${file}`)
}
assert.equal(manifest.parent.mergeDeltas['packages/rume/src/server.mjs'].fromSha256, '644ba62a444aa4abe31a91ae6395753c323197ddbbc8939749f078c29594461e')
assert.equal(manifest.parent.mergeDeltas['packages/rume/src/store.mjs'].fromSha256, '05184574337c7cfac537bdad4471b7f2043c154e9656baffef0039bf9bccdff3')
assert.equal(manifest.parent.mergeDeltas['packages/rume/src/mcp.mjs'].fromSha256, '1b2cf253ee5cbbc803540c436788aeadf2e679ded8d8571f17317bf0ed39ca0d')
assert.equal(manifest.controls.blockedSendSemantics, 'pair/rate-limit blocked with zero deliveries: blocked[] populated, notWakeable=[], no fallback key; note says no agent delivery')
const mcpSource = readFileSync(resolve('packages/rume/src/mcp.mjs'), 'utf8')
assert.match(mcpSource, /queued for a live inbox/, 'queued fallback text must remain for real queued deliveries')
const controlsSource = readFileSync(resolve('packages/rume/test/rume006-controls.test.mjs'), 'utf8')
assert.match(controlsSource, /R6-08 \(F2\): pair\/rate-limit blocked sends must not claim a queued delivery/)

const runGate = readFileSync(resolve('scripts/rume006/run-gate.sh'), 'utf8')
const runGateCore = readFileSync(resolve('scripts/rume006/run-gate-core.sh'), 'utf8')
const executable = runGateCore
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'))
  .join('\n')
assert.equal(executable.includes('HEAD^'), false, 'run-gate core contains an executable parent-history lookup')
assert.equal(executable.includes('source_identity post-install'), true, 'post-install identity check is missing')
assert.equal(executable.includes('requireClean: true'), false, 'run-gate core must not inline package logic')
assert.equal(runGate.includes('run-gate-core.sh'), true, 'run-gate must call the committed core launcher')
assert.equal(runGate.includes('extract-correlation.mjs'), true, 'run-gate must perform in-lane manager-log extraction')
assert.equal(runGate.includes('MANAGER_LOG_SHA256'), true, 'run-gate must hash the preserved manager log')
const binding = JSON.parse(readFileSync(resolve('scripts/rume006/manager-job-binding.json'), 'utf8'))
assert.equal(binding.schema, 'rume006-manager-job-binding/v1')
assert.equal(binding.syntheticRunId, 'synthetic-rume006-job-0001')
assert.match(binding.managerJob.id, /^[0-9a-f-]{36}$/)
assert.equal(binding.managerJob.commandId, '6d81246b-0486-46ca-8c85-aef0eff1cd09')
const packEvidence = readFileSync(resolve('scripts/rume006/pack-evidence.mjs'), 'utf8')
assert.equal(packEvidence.includes('requireClean: true'), true, 'pack evidence must require clean source')

console.log(
  `IDENTITY phase=${phase} head=${expectedSha} tree=${expectedTree} manifest=${manifestSha} files=${Object.keys(hashes).length} clean=true`,
)
