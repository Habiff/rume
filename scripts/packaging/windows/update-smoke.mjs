// Actual installed CLI update, health reconnect and rollback on runner5.
import {execFileSync,spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {copyFileSync,mkdtempSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {once} from 'node:events'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {DIST,ROOT} from '../common.mjs'
import {startQaLoopback} from './qa-loopback.mjs'

const work=mkdtempSync(join(tmpdir(),'RumeQA-'))
writeFileSync(join(work,'.rume-qa'),'synthetic')
const fixture=await startQaLoopback(work)
const root=join(work,'Programs','RumePreview'),home=join(work,'RumePreview','data')
const env={...process.env,HABIFF_RUME_HOME:home,HABIFF_RUME_HOST:'127.0.0.1',RUME_REQUIRE_FIXTURE:'1',HABIFF_RUME_QA:work,HABIFF_RUME_PROFILE:join(work,'RumePreview'),HABIFF_RUME_UPDATE_CHECK:'0',CI:'true'}
const active=()=>readFileSync(join(root,'current.txt'),'utf8')
const runtime=()=>join(active(),'runtime','node.exe')
const bin=()=>join(active(),'app','bin','habiff-rume.mjs')
const load=name=>import(pathToFileURL(join(active(),'app','src',name+'.mjs')).href)
const run=(file,args,options={})=>new Promise((resolve,reject)=>{
 const child=spawn(file,args,{cwd:work,env,stdio:['ignore','pipe','pipe'],...options})
 let stdout='',stderr=''
 child.stdout.on('data',chunk=>stdout+=chunk)
 child.stderr.on('data',chunk=>stderr+=chunk)
 const timer=setTimeout(()=>{child.kill();reject(new Error(`${file} timed out: ${stderr}`))},options.timeout||120000)
 child.on('error',reject)
 child.on('exit',(code,signal)=>{clearTimeout(timer);if(code!==0)reject(new Error(`${file} ${args.join(' ')} exited ${code??signal}: ${stderr}`));else resolve({stdout,stderr})})
})
let service
let client
const cfg=()=>JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
const start=async()=>{
 assert.equal(service,undefined)
 const {resolveQaConnector}=await load('qa-mode')
 assert.equal(resolveQaConnector(env,{home,profile:env.HABIFF_RUME_PROFILE}).syntheticOrigin,fixture.origin)
 service=spawn(runtime(),[join(active(),'app','src','serve.mjs'),'--host','127.0.0.1','--port',String(cfg().port)],{cwd:work,env,stdio:['ignore','pipe','pipe']})
 let stdout='',stderr=''
 service.stdout.on('data',c=>stdout+=c)
 service.stderr.on('data',c=>stderr+=c)
 const {RumeClient}=await load('client')
 client=new RumeClient(cfg())
 for(let i=0;i<150;i++){
  if(service.exitCode!==null)throw new Error(`installed server exited: ${stderr}`)
  try{if((await client.health()).ok)return}catch{}
  await delay(100)
 }
 throw new Error(`installed server did not start: ${stderr}`)
}
const stop=async()=>{
 if(!service)return
 if(service.exitCode!==null){service=undefined;return}
 const exited=once(service,'exit')
 const {cmdStop}=await load('cli')
 await cmdStop(['--json'],{home,env})
 await Promise.race([exited,delay(10000).then(()=>{throw new Error('installed server did not stop')})])
 service=undefined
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
