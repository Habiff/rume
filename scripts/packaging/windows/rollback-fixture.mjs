// QA-only higher-version target used to force a doctor failure from the
// repaired 0.4.1 updater and prove rollback restores 0.4.1. Never shipped.
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { DIST, ROOT, stageApp } from '../common.mjs'

assert.equal(process.platform, 'win32')
const tools = join(ROOT, 'scripts', 'packaging', 'windows')
const out = join(DIST, 'rollback-setup')
mkdirSync(out, { recursive: true })
const stage = join(out, 'stage')
await stageApp(stage)
const manifestPath = join(stage, 'app', 'package.json')
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
assert.equal(manifest.version, '0.4.1')
manifest.version = '0.4.2-rollback.1'
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')
// QA-only wrapper: all commands delegate to the real CLI, but doctor fails
// once so the updater must roll back to the known-good 0.4.1 target.
const binPath = join(stage, 'app', 'bin', 'habiff-rume.mjs')
writeFileSync(binPath, `#!/usr/bin/env node\nif (process.argv[2] === 'doctor') {\n  console.log(JSON.stringify({ ok: false, checks: [{ name: 'QA forced target doctor', ok: false }] }))\n  process.exit(1)\n}\nawait import('../src/cli.mjs').then(({ main }) => main())\n`)
assert.match(readFileSync(binPath, 'utf8'), /QA forced target doctor/)
mkdirSync(join(stage, 'runtime'), { recursive: true })
copyFileSync(process.execPath, join(stage, 'runtime', 'node.exe'))
copyFileSync(join(dirname(process.execPath), 'LICENSE'), join(stage, 'runtime', 'LICENSE'))
const publish = (dir, ...args) => execFileSync('dotnet', ['publish', join(tools, 'setup'), '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-o', dir, ...args], { stdio: 'inherit' })
publish(join(out, 'launcher'), '-p:AssemblyName=Rume')
copyFileSync(join(out, 'launcher', 'Rume.exe'), join(stage, 'Rume.exe'))
const zip = join(out, 'payload.zip')
execFileSync('python', ['-m', 'zipfile', '-c', zip, ...['app', 'runtime', 'Rume.exe'].map(name => join(stage, name))])
execFileSync('python', [join(tools, 'verify_payload.py'), stage, zip])
publish(out, '-p:AssemblyName=Rume-Rollback-Setup', `-p:Payload=${zip}`)
const installer = join(out, 'Rume-Rollback-Setup.exe')
const receipt = {
  kind: 'qa-only-rollback-target',
  version: '0.4.2-rollback.1',
  commit: process.env.RUME_QA_COMMIT,
  tree: process.env.RUME_QA_TREE,
  node: process.version,
  bytes: statSync(installer).size,
  sha256: createHash('sha256').update(readFileSync(installer)).digest('hex'),
  productionVersion: '0.4.1',
  note: 'Synthetic target used only to force target-doctor failure and verify restoration of 0.4.1.',
}
writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
console.log(receipt)
