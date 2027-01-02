import test from 'node:test'
import assert from 'node:assert/strict'
import {detectInstall, runUpdate} from '../src/update.mjs'
import {readFileSync} from 'node:fs'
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
import {join} from 'node:path'
import {tmpdir} from 'node:os'
test('preview doctor sees staged target; failure restores original before restarting',async()=>{
 const home=mkdtempSync(join(tmpdir(),'preview-'))
 const root=join(home,'Programs','RumePreview');mkdirSync(root,{recursive:true})
 const old=join(root,'a'.repeat(32)),next=join(root,'b'.repeat(32))
 const bin=d=>join(d,'app','bin','habiff-rume.mjs')
 const activate=d=>writeFileSync(join(root,'current.txt'),d)
 activate(old);const starts=[]
 const result=await runUpdate({home,dataFile:join(home,'data'),current:'0.2.0',binPath:bin(old),platform:'win32',from:join(home,'Rume-Preview-Setup.exe'),deps:{checksum:'a'.repeat(64),verify:async()=>true,stop:async()=>{},start:async({binPath})=>starts.push(binPath),doctor:async()=>1,run:(_,args)=>{activate(args[0]==='--restore-preview'?old:next);return {code:0}}}})
 assert.deepEqual(starts,[bin(next),bin(old)]);assert.equal(result.rolledBack,true)
})

test('installed updater smoke uses exact prior source, real CLI health and doctor rollback',()=>{
 const smoke=read('update-smoke.mjs')
 const previous=read('previous-fixture.mjs')
 const build=read('native-build.mjs')
 for(const token of ["'update'","'--checksum'","client.health()","'0.4.1'","'0.4.0'",'rolledBack','update keeps data']) assert.ok(smoke.includes(token))
 assert.match(previous,/git.*archive.*previous.*packages\/rume/)
 assert.ok(build.includes('previous-fixture.mjs'))
 assert.ok(build.includes('update-smoke.mjs'))
 assert.ok(!build.includes('qa-doctor.mjs'))
})
