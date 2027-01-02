import test from 'node:test'
import assert from 'node:assert/strict'
import {detectInstall, runUpdate} from '../src/update.mjs'
import {validatePreviewActivation} from '../src/update-paths.mjs'
import {readFileSync,existsSync,cpSync,rmSync} from 'node:fs'
const read = path => readFileSync(new URL('../../../scripts/packaging/windows/'+path,import.meta.url),'utf8')
const binPath = 'C:/Users/QA/AppData/Local/Programs/RumePreview/build/app/bin/habiff-rume.mjs'
test('preview cannot use stable feed or an arbitrary stable installer',async()=>{
  assert.deepEqual(detectInstall({binPath,platform:'win32'}),{kind:'native',platform:'win32',channel:'preview'})
  for(const from of [undefined,'stable.exe']) await assert.rejects(runUpdate({binPath,platform:'win32',from,deps:{fetchImpl:assert.fail}}),/preview/i)
})
test('launcher pins home before starting any child',()=>{
 const s=read('setup/Program.cs'); assert.doesNotMatch(s,/ContainsKey\("HABIFF_RUME_HOME"/); assert.match(s,/launch.Environment\["HABIFF_RUME_HOME"\] = home/)
})
test('installed owner sends via WebView input, not owner API',()=>{
 assert.doesNotMatch(read('native-smoke.mjs'),/auth:\s*'owner'/)
 assert.match(read('host/Program.cs'),/Input.insertText/)
})
import {mkdtempSync,writeFileSync,mkdirSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
test('preview doctor sees staged target; failure restores original before restarting',async()=>{
 const home=mkdtempSync(join(tmpdir(),'preview-'))
 const root=join(home,'Programs','RumePreview');mkdirSync(root,{recursive:true})
 const old=join(root,'a'.repeat(32)),next=join(root,'1234567890abcdef1234567890abcdef')
 const bin=d=>join(d,'app','bin','habiff-rume.mjs')
 const activate=d=>writeFileSync(join(root,'current.txt'),d)
 activate(old);const starts=[]
 const result=await runUpdate({home,dataFile:join(home,'data'),current:'0.2.0',binPath:bin(old),platform:'win32',from:join(home,'Rume-Preview-Setup.exe'),deps:{checksum:'a'.repeat(64),verify:async()=>true,stop:async()=>{},start:async({binPath})=>starts.push(binPath),doctor:async()=>1,run:(_,args)=>{activate(args[0]==='--restore-preview'?old:next);if(args[0]!=='--restore-preview'){mkdirSync(dirname(bin(next)),{recursive:true});writeFileSync(bin(next),'#!/usr/bin/env node\n');writeFileSync(join(next,'app','package.json'),JSON.stringify({version:'0.4.1'}))}return {code:0}}}})
 assert.deepEqual(starts,[bin(next),bin(old)]);assert.equal(result.rolledBack,true)
 assert.equal(result.reason,'doctor reported a failure')
 assert.ok(starts.length===2)

})

test('installed updater smoke uses exact prior source, real CLI health and doctor rollback',()=>{
 const smoke=read('update-smoke.mjs')
 const native=read('native-smoke.mjs')
 assert.match(native,/packageVersion\(/)
 assert.ok(!native.includes("assert.equal(version(),'0.4.0')"),'native smoke must not pin the current candidate to the prior 0.4.0 fixture')
 const previous=read('previous-fixture.mjs')
 const build=read('native-build.mjs')
 for(const token of ["'update'","'--checksum'","client.health()","'0.4.1'","'0.4.0'",'rolledBack','update keeps data']) assert.ok(smoke.includes(token))
 assert.match(previous,/cpSync\(fixture,join\(stage,'app'\)/)
 assert.match(previous,/assert.equal\(process.platform,'win32'/)
 assert.ok(build.includes('previous-fixture.mjs'))
 assert.ok(build.includes('update-smoke.mjs'))
 assert.match(smoke,/startQaLoopback\(work\)/)
 assert.match(smoke,/startQaLoopback/)
 assert.match(read('qa-loopback.mjs'),/agent-mail-origin/)
 assert.match(smoke,/await fixture.close\(\)/)
 assert.ok(!build.includes('qa-doctor.mjs'))
 assert.match(read('rollback-fixture.mjs'),/QA forced target doctor/)
 assert.ok(!smoke.includes('qa-doctor.mjs'))
 assert.ok(!read('rollback-fixture.mjs').includes('QA_MARKER'))
 assert.match(read('rollback-fixture.mjs'),/verify_payload.py/)
 assert.match(read('setup/Program.cs'),/File\.WriteAllText\(pointer, dir\)/)
 assert.match(read('previous-fixture.mjs'),/installerCommit/)
 assert.ok(build.includes('rollback-fixture.mjs'))
 assert.ok(smoke.includes('path-${label}.json'))
 assert.match(smoke,/targetVersion,'0.4.2-rollback.1'/)
 assert.match(smoke,/legacyRollback/)
 assert.ok(smoke.includes("finalVersion:'0.4.1'"))
})

test('previous fixture is self-contained without git history',async()=>{
 const {execFileSync}=await import('node:child_process')
 const isolated=mkdtempSync(join(tmpdir(),'rume-266-shallow-'))
 const source=process.cwd()
 // actions/checkout is detached: clone the exact candidate commit, never a
 // hard-coded predecessor QA branch that a successor checkout may not have.
 const head=execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8'}).trim()
 assert.match(head,/^[a-f0-9]{40}$/)
 execFileSync('git',['init','--quiet',isolated])
 const git=(...args)=>execFileSync('git',['-C',isolated,...args],{encoding:'utf8'}).trim()
 git('remote','add','origin',source)
 git('fetch','--quiet','--no-tags','--depth=1','origin',head)
 git('checkout','--quiet','--detach','FETCH_HEAD')
 rmSync(join(isolated,'.git','objects','info','alternates'),{force:true})
 const previous='e921b0674bc69aa7b220da5805f86995afec6f8b'
 assert.throws(()=>git('cat-file','-e',previous+'^{commit}'),'base object must actually be absent')
 assert.equal(git('rev-parse','HEAD'),head,'fixture clone must test the exact candidate source')
 cpSync(new URL('../../../scripts/packaging/windows/previous-fixture.mjs',import.meta.url),join(isolated,'scripts/packaging/windows/previous-fixture.mjs'))
 cpSync(new URL('../../../scripts/packaging/windows/test-fixtures/previous-0.4.0',import.meta.url),join(isolated,'scripts/packaging/windows/test-fixtures/previous-0.4.0'),{recursive:true})
 const out=mkdtempSync(join(tmpdir(),'rume-266-out-'))
 const env={...process.env,RUME_QA_PREVIOUS_STAGE_ONLY:'1',RUME_QA_PREVIOUS_COMMIT:previous,RUME_QA_PREVIOUS_TREE:'f08a7b500292fa96b0a2979e29c55f02134d93a1',RUME_QA_DIST:out}
 const script=join(isolated,'scripts/packaging/windows/previous-fixture.mjs')
 const output=execFileSync(process.execPath,[script],{cwd:isolated,env,encoding:'utf8'})
 const metadata=JSON.parse(readFileSync(join(out,'previous-stage','app','build.json'),'utf8'))
 assert.equal(metadata.commit,previous)
 assert.equal(metadata.tree,'f08a7b500292fa96b0a2979e29c55f02134d93a1')
 assert.equal(JSON.parse(readFileSync(join(out,'previous-stage','app','package.json'))).version,'0.4.0')
 assert.match(output,/self-contained/)
})

test('preview activation accepts exact GUID N names and reports the advanced package version',async()=>{
 const home=mkdtempSync(join(tmpdir(),'preview-advance-'))
 const root=join(home,'Programs','RumePreview');mkdirSync(root,{recursive:true})
 const old=join(root,'a'.repeat(32)),next=join(root,'1234567890abcdef1234567890abcdef')
 const bin=d=>join(d,'app','bin','habiff-rume.mjs')
 mkdirSync(dirname(bin(old)),{recursive:true});writeFileSync(bin(old),'#!/usr/bin/env node\n')
 writeFileSync(join(root,'current.txt'),old)
 const starts=[]
 const result=await runUpdate({home,dataFile:join(home,'data'),current:'0.4.0',binPath:bin(old),platform:'win32',from:join(home,'Rume-Preview-Setup.exe'),deps:{checksum:'a'.repeat(64),verify:async()=>true,stop:async()=>{},start:async({binPath})=>starts.push(binPath),doctor:async()=>0,run:()=>{
  mkdirSync(dirname(bin(next)),{recursive:true})
  writeFileSync(bin(next),'#!/usr/bin/env node\n')
  writeFileSync(join(next,'app','package.json'),JSON.stringify({version:'0.4.1'}))
  writeFileSync(join(root,'current.txt'),next)
  return {code:0}
 }}})
 assert.equal(result.updated,true)
 assert.equal(result.targetVersion,'0.4.1')
 assert.deepEqual(starts,[bin(next)])
})

test('a non-advancing or missing activated package fails before target start and restores the old preview',async()=>{
 for(const withManifest of [false,true]) {
  const home=mkdtempSync(join(tmpdir(),'preview-not-advance-'))
  const root=join(home,'Programs','RumePreview');mkdirSync(root,{recursive:true})
  const old=join(root,'a'.repeat(32)),next=join(root,'1234567890abcdef1234567890abcdef')
  const bin=d=>join(d,'app','bin','habiff-rume.mjs')
  mkdirSync(dirname(bin(old)),{recursive:true});writeFileSync(bin(old),'#!/usr/bin/env node\n')
  writeFileSync(join(root,'current.txt'),old)
  const starts=[]
  const result=await runUpdate({home,dataFile:join(home,'data'),current:'0.4.0',binPath:bin(old),platform:'win32',from:join(home,'Rume-Preview-Setup.exe'),deps:{checksum:'a'.repeat(64),verify:async()=>true,stop:async()=>{},start:async({binPath})=>starts.push(binPath),doctor:async()=>0,run:(_,args)=>{
   if(args[0]==='--restore-preview')writeFileSync(join(root,'current.txt'),old)
   else {
    writeFileSync(join(root,'current.txt'),next)
    if(withManifest){mkdirSync(join(next,'app'),{recursive:true});writeFileSync(join(next,'app','package.json'),JSON.stringify({version:'0.4.0'}))}
   }
   return {code:0}
  }}})
  assert.equal(result.rolledBack,true)
  assert.match(result.reason,/Activated preview (?:is missing|version did not advance)/)
  assert.deepEqual(starts,[bin(old)])
  assert.equal(readFileSync(join(root,'current.txt'),'utf8'),old)
 }
})
