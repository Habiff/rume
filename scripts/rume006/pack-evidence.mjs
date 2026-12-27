import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const common = await import(pathToFileURL(resolve('scripts/packaging/common.mjs')).href)
const result = await common.packNpmPackage('/tmp/rume006-evidence/package', { requireClean: false })
for (const [key, file] of [['VER', result.versioned], ['STB', result.stable]]) {
  const bytes = statSync(file).size
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex')
  console.log(`${key}=${basename(file)} BYTES=${bytes} SHA256=${sha}`)
}
const m = result.metadata
console.log(`META clean=${m.clean} dirty=${m.dirty} sha=${m.commit} tree=${m.tree} version=${m.version} versionMatches=${m.versionMatches}`)