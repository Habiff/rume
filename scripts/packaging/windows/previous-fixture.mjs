// Runner5-only prior preview source; never staged into the customer payload.
import {execFileSync} from 'node:child_process'
import {copyFileSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
import {DIST,ROOT} from '../common.mjs'

const previous=process.env.RUME_QA_PREVIOUS_COMMIT
assert.match(previous||'',/^[a-f0-9]{40}$/,'exact previous source is required')
const archive=join(DIST,'previous.zip')
execFileSync('git',['archive','--format=zip','--prefix=app/',`--output=${archive}`,`${previous}:packages/rume`])
const stage=join(DIST,'previous-stage')
mkdirSync(join(stage,'runtime'),{recursive:true})
execFileSync('python',['-m','zipfile','-e',archive,stage])
assert.equal(JSON.parse(readFileSync(join(stage,'app','package.json'))).version,'0.4.0')
copyFileSync(process.execPath,join(stage,'runtime','node.exe'))
copyFileSync(join(dirname(process.execPath),'LICENSE'),join(stage,'runtime','LICENSE'))
const project=join(ROOT,'scripts','packaging','windows','setup')
const publish=(dir,...args)=>execFileSync('dotnet',['publish',project,'-c','Release','-r','win-x64','--self-contained','true','-o',dir,...args],{stdio:'inherit'})
publish(join(DIST,'previous-launcher'),'-p:AssemblyName=Rume')
copyFileSync(join(DIST,'previous-launcher','Rume.exe'),join(stage,'Rume.exe'))
const zip=join(DIST,'previous-payload.zip')
execFileSync('python',['-m','zipfile','-c',zip,...['app','runtime','Rume.exe'].map(name=>join(stage,name))])
publish(join(DIST,'previous-setup'),'-p:AssemblyName=PreviousFixture',`-p:Payload=${zip}`)
console.log('PASS previous preview packaged from exact source',previous)
const installer=join(DIST,'previous-setup','PreviousFixture.exe')
const receipt={commit:previous,tree:execFileSync('git',['rev-parse',previous+'^{tree}'],{encoding:'utf8'}).trim(),node:process.version,bytes:statSync(installer).size,sha256:createHash('sha256').update(readFileSync(installer)).digest('hex')}
writeFileSync(join(DIST,'previous-setup','receipt.json'),JSON.stringify(receipt,null,2))
console.log(receipt)
