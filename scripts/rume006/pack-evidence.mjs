import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const expectedSha = process.env.RUME006_SHA || process.env.HABIFF_RUME_ACCEPTED_SHA
const expectedTree = process.env.RUME006_TREE || process.env.HABIFF_RUME_ACCEPTED_TREE
const expectedManifest = process.env.RUME006_MANIFEST_SHA || process.env.HABIFF_RUME_ACCEPTED_MANIFEST_SHA256
assert.match(expectedSha || '', /^[0-9a-f]{40}$/, 'RUME006_SHA is required for exact packaging identity')
assert.match(expectedTree || '', /^[0-9a-f]{40}$/, 'RUME006_TREE is required for exact packaging identity')
assert.match(expectedManifest || '', /^[0-9a-f]{64}$/, 'RUME006_MANIFEST_SHA is required for exact packaging identity')

const env = {
  ...process.env,
  HABIFF_RUME_ACCEPTED_SHA: expectedSha,
  HABIFF_RUME_ACCEPTED_TREE: expectedTree,
  HABIFF_RUME_ACCEPTED_MANIFEST_SHA256: expectedManifest,
  HABIFF_RUME_SOURCE: `gitea-ohio:Habiff/rume.git@${process.env.RUME006_REF || 'feat/rume006-final-consolidated-20261227'}`,
}
const common = await import(pathToFileURL(resolve('scripts/packaging/common.mjs')).href)
const result = await common.packNpmPackage('/tmp/rume006-evidence/package', { env, requireClean: true })
assert.equal(result.metadata.clean, true)
assert.equal(result.metadata.dirty, false)
assert.equal(result.metadata.commit, expectedSha)
assert.equal(result.metadata.tree, expectedTree)
assert.equal(result.metadata.acceptedSha, expectedSha)
assert.equal(result.metadata.acceptedTree, expectedTree)
assert.equal(result.metadata.acceptedManifestSha256, expectedManifest)
assert.equal(result.metadata.versionMatches, true)

for (const [key, file] of [['VER', result.versioned], ['STB', result.stable]]) {
  const bytes = statSync(file).size
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex')
  console.log(`${key}=${basename(file)} BYTES=${bytes} SHA256=${sha}`)
}
const m = result.metadata
console.log(`META clean=${m.clean} dirty=${m.dirty} sha=${m.commit} tree=${m.tree} manifest=${m.acceptedManifestSha256} version=${m.version} versionMatches=${m.versionMatches}`)
