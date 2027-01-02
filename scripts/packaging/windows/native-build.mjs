import { stageApp, DIST, ROOT } from '../common.mjs'
import { execFileSync } from 'node:child_process'
import { mkdirSync, copyFileSync, readFileSync, writeFileSync, statSync, existsSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
assert.equal(process.versions.node.split('.')[0], '24')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const commit = git('rev-parse', 'HEAD')
const tree = git('rev-parse', 'HEAD^{tree}')
assert.equal(commit, process.env.EXPECTED_COMMIT)
assert.equal(git('status', '--porcelain'), '')
console.log({ commit, tree })
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' })
const work = join(DIST, `native-${Date.now()}`)
const stage = join(work, 'stage')
const tools = join(ROOT, 'scripts', 'packaging', 'windows')
const publish = (name, out, ...options) => run('dotnet','publish',join(tools,name),'-c','Release','-r','win-x64','--self-contained','true','-o',out,...options)
await stageApp(stage)
assert.ok(!readdirSync(join(stage,'app','src')).some(name=>name.includes('fixture')))
for (const name of readdirSync(join(stage,'app','src'))) {
  const file = join(stage,'app','src',name)
  if (name.endsWith('.mjs')) assert.ok(!readFileSync(file,'utf8').includes('Synthetic QA fixture marker — do not ship'), 'QA fixture leaked into staged app')
}
assert.ok(!readdirSync(join(stage,'app','src')).some(name=>name.includes('fixture')))
for (const name of readdirSync(join(stage,'app','src'))) {
  const file = join(stage,'app','src',name)
  if (name.endsWith('.mjs')) assert.ok(!readFileSync(file,'utf8').includes('Synthetic QA fixture marker — do not ship'), 'QA fixture leaked into staged app')
}
mkdirSync(join(stage,'runtime'))
copyFileSync(process.execPath, join(stage,'runtime','node.exe'))
copyFileSync(join(dirname(process.execPath),'LICENSE'), join(stage,'runtime','LICENSE'))
publish('host',join(stage,'app','desktop','native'))
publish('setup',join(work,'launcher'),'-p:AssemblyName=Rume')
copyFileSync(join(work,'launcher','Rume.exe'),join(stage,'Rume.exe'))
const zip = join(work,'payload.zip')
run('python','-m','zipfile','-c',zip,...['app','runtime','Rume.exe'].map(name=>join(stage,name)))
run('python',join(tools,'verify_payload.py'),stage,zip)
const out = join(DIST,'private-preview')
publish('setup',out,'-p:AssemblyName=Rume-Preview-Setup',`-p:Payload=${zip}`)
const installer = join(out,'Rume-Preview-Setup.exe')
const receipt = { commit, tree, node:process.version, bytes:statSync(installer).size, sha256:createHash('sha256').update(readFileSync(installer)).digest('hex') }
writeFileSync(join(out,'receipt.json'),JSON.stringify(receipt,null,2))
console.log(receipt)
