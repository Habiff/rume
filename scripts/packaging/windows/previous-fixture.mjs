// Runner5-only prior preview source; never staged into the customer payload.
// The exact e921b06 package travels with the QA branch: a shallow checkout
// need not have its historical commit or even a .git directory.
import {execFileSync} from 'node:child_process'
import {copyFileSync,cpSync,mkdirSync,readFileSync,readdirSync,statSync,writeFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {DIST,ROOT} from '../common.mjs'

const previous=process.env.RUME_QA_PREVIOUS_COMMIT
const tree=process.env.RUME_QA_PREVIOUS_TREE
assert.equal(previous,'e921b0674bc69aa7b220da5805f86995afec6f8b')
assert.equal(tree,'f08a7b500292fa96b0a2979e29c55f02134d93a1')
const dist=process.env.RUME_QA_DIST||DIST
assert.ok(dist,'QA output directory required')
const stage=join(dist,'previous-stage')
const fixture=join(ROOT,'scripts','packaging','windows','test-fixtures','previous-0.4.0','app')
cpSync(fixture,join(stage,'app'),{recursive:true})
const manifest=JSON.parse(readFileSync(join(ROOT,'scripts','packaging','windows','test-fixtures','previous-0.4.0','manifest.json'),'utf8'))
assert.equal(manifest.commit,previous)
assert.equal(manifest.tree,tree)
const walk=d=>readdirSync(d,{withFileTypes:true}).flatMap(entry=>{const file=join(d,entry.name);return entry.isDirectory()?walk(file):[file]})
const files=walk(stage)
for(const [name,digest] of Object.entries(manifest.files)) {
  const file=join(stage,'app',...name.split('/'))
  assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),digest,`previous fixture differs: ${name}`)
}
assert.deepEqual(files.map(file=>file.slice(stage.length+1).replaceAll('\\','/')).sort(),Object.keys(manifest.files).map(name=>'app/'+name).sort())
const metadata=JSON.parse(readFileSync(join(stage,'app','build.json'),'utf8'))
assert.equal(metadata.commit,previous)
assert.equal(metadata.tree,tree)
assert.equal(metadata.version,'0.4.0')
assert.equal(JSON.parse(readFileSync(join(stage,'app','package.json'))).version,'0.4.0')
mkdirSync(join(stage,'runtime'),{recursive:true})
copyFileSync(process.execPath,join(stage,'runtime','node.exe'))
copyFileSync(process.platform==='win32'?join(dirname(process.execPath),'LICENSE'):join(ROOT,'scripts','packaging','windows','test-fixtures','previous-0.4.0','runtime-LICENSE'),join(stage,'runtime','LICENSE'))
if(process.env.RUME_QA_PREVIOUS_STAGE_ONLY==='1') {
  console.log('PASS self-contained previous preview source',previous,tree)
  process.exit(0)
}
assert.equal(process.platform,'win32','Native installer compilation requires runner5 Windows')
const project=join(ROOT,'scripts','packaging','windows','setup')
const publish=(dir,...args)=>execFileSync('dotnet',['publish',project,'-c','Release','-r','win-x64','--self-contained','true','-o',dir,...args],{stdio:'inherit'})
publish(join(dist,'previous-launcher'),'-p:AssemblyName=Rume')
copyFileSync(join(dist,'previous-launcher','Rume.exe'),join(stage,'Rume.exe'))
const zip=join(dist,'previous-payload.zip')
execFileSync('python',['-m','zipfile','-c',zip,...['app','runtime','Rume.exe'].map(name=>join(stage,name))])
publish(join(dist,'previous-setup'),'-p:AssemblyName=PreviousFixture',`-p:Payload=${zip}`)
console.log('PASS self-contained previous preview source',previous,tree)
const installer=join(dist,'previous-setup','PreviousFixture.exe')
const receipt={commit:previous,tree,appCommit:previous,appTree:tree,installerCommit:process.env.RUME_QA_COMMIT||'unrecorded',installerTree:process.env.RUME_QA_TREE||'unrecorded',bridge:'current-installer-plus-pinned-0.4.0-app',node:process.version,bytes:statSync(installer).size,sha256:createHash('sha256').update(readFileSync(installer)).digest('hex')}
writeFileSync(join(dist,'previous-setup','receipt.json'),JSON.stringify(receipt,null,2))
console.log(receipt)
