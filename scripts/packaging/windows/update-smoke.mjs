// Actual installed CLI update, health reconnect and rollback on runner5.
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {copyFileSync,mkdtempSync,readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {qaCommand} from './qa-command.mjs'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {DIST,ROOT} from '../common.mjs'
import {startQaLoopback} from './qa-loopback.mjs'

const work=mkdtempSync(join(tmpdir(),'RumeQA-'))
writeFileSync(join(work,'.rume-qa'),'synthetic')
mkdirSync(join(work,'qa-evidence'),{recursive:true})
const fixture=await startQaLoopback(work)
const root=join(work,'Programs','RumePreview'),home=join(work,'RumePreview','data')
const env={...process.env,HABIFF_RUME_HOME:home,HABIFF_RUME_HOST:'127.0.0.1',RUME_REQUIRE_FIXTURE:'1',HABIFF_RUME_QA:work,HABIFF_RUME_PROFILE:join(work,'RumePreview'),HABIFF_RUME_UPDATE_CHECK:'0',CI:'true'}
const active=()=>readFileSync(join(root,'current.txt'),'utf8')
const runtime=()=>join(active(),'runtime','node.exe')
const bin=()=>join(active(),'app','bin','habiff-rume.mjs')
const load=name=>import(pathToFileURL(join(active(),'app','src',name+'.mjs')).href)
let evidenceIndex=0
const run=async(file,args)=>{
 try { return await qaCommand(file,args,{cwd:work,env,secrets:existsSync(join(home,'config.json'))?[cfg().ownerToken,cfg().agentKey]:[]}) }
 catch(error) {
  const index=evidenceIndex++
  writeFileSync(join(work,'qa-evidence',`command-${index}.txt`),error.message)
  console.error(`QA command evidence: qa-evidence/command-${index}.txt`)
  throw error
 }
}
let running
let client
const cfg=()=>JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
const start=async()=>{
 assert.equal(running,undefined)
 const {resolveQaConnector}=await load('qa-mode')
 assert.equal(resolveQaConnector(env,{home,profile:env.HABIFF_RUME_PROFILE}).syntheticOrigin,fixture.origin)
 await run(runtime(),[bin(),'start','--json','--no-open'])
 const {RumeClient}=await load('client')
 client=new RumeClient(cfg())
 for(let i=0;i<150;i++){
  try{if((await client.health()).ok)return}catch{}
  await delay(100)
 }
 throw new Error('installed server did not become healthy')
}
const stop=async()=>{
 if(!running)return
 const {cmdStop}=await load('cli')
 await cmdStop(['--json'],{home,env})
 running=undefined
}
try{
 execFileSync(join(DIST,'previous-setup','PreviousFixture.exe'),['--test-install'],{cwd:work,env,timeout:120000})
 assert.equal(JSON.parse(readFileSync(join(active(),'app','package.json'))).version,'0.4.0')
 const {ensureConfig}=await load('config')
 ensureConfig({home,host:'127.0.0.1',env})
 await start()
 assert.equal((await client.health()).version,'0.4.0')
 await client.register({name:'helper'})
 const message=await client.request('POST','/api/messages',{body:{text:'update keeps data',channel:'general',from:'helper'},auth:'agent'})
 const saved={ownerToken:cfg().ownerToken,agentKey:cfg().agentKey,url:cfg().url,messageId:message.message.id}
 const expected=(name)=>JSON.parse(readFileSync(join(DIST,name,'receipt.json'),'utf8'))
 const expectedCurrent=expected('private-preview'),expectedPrevious=expected('previous-setup')
 const installer=join(DIST,'private-preview','Rume-Preview-Setup.exe')
 const result=JSON.parse((await run(runtime(),[bin(),'update','--json','--from',installer,'--checksum',expectedCurrent.sha256])).stdout)
 assert.equal(result.updated,true)
 assert.equal(JSON.parse(readFileSync(join(active(),'app','package.json'))).version,'0.4.1')
 await start()
 assert.equal((await client.health()).version,'0.4.1')
 assert.equal((await client.search({query:'update keeps data'})).results[0].id,saved.messageId)
 assert.deepEqual({ownerToken:cfg().ownerToken,agentKey:cfg().agentKey,url:cfg().url},{ownerToken:saved.ownerToken,agentKey:saved.agentKey,url:saved.url})
 console.log('PASS actual 0.4.0 to 0.4.1 update, health reconnect, same data and keys')
 await stop()
 // A copied QA CLI wrapper fails only the target doctor. No production change.
 copyFileSync(join(ROOT,'scripts','packaging','windows','test-fixtures','qa-doctor.mjs'),join(active(),'app','src','qa-doctor.mjs'))
 const previousInstaller=join(DIST,'previous-setup','PreviousFixture.exe')
 const rolled=JSON.parse((await run(runtime(),[join(active(),'app','src','qa-doctor.mjs'),'update','--json','--from',previousInstaller,'--checksum',expectedPrevious.sha256])).stdout)
 assert.equal(rolled.rolledBack,true)
 assert.equal(JSON.parse(readFileSync(join(active(),'app','package.json'))).version,'0.4.0')
 await start()
 assert.equal((await client.health()).version,'0.4.0')
 assert.equal((await client.search({query:'update keeps data'})).results[0].id,saved.messageId)
 assert.deepEqual({ownerToken:cfg().ownerToken,agentKey:cfg().agentKey,url:cfg().url},{ownerToken:saved.ownerToken,agentKey:saved.agentKey,url:saved.url})
 console.log('PASS forced target doctor failure restores 0.4.0, health reconnect and same data')
 writeFileSync(join(work,'update-receipt.json'),JSON.stringify({updated:result,rollback:rolled,finalVersion:'0.4.0',currentInstaller:expectedCurrent,previousInstaller:expectedPrevious,syntheticOriginProvisioned:true,qaOutsideInstalledApps:true},null,2))
 await stop()
}finally{
 await stop()
 await fixture.close()
}
