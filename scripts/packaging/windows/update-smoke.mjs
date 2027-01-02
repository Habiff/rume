// Actual installed CLI update, health reconnect and rollback on runner5.
import {execFileSync} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {mkdtempSync,readFileSync,writeFileSync,existsSync,mkdirSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {qaCommand,redactQaText} from './qa-command.mjs'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {DIST,ROOT} from '../common.mjs'
import {startQaLoopback} from './qa-loopback.mjs'
import {canonicalizePreviewPointer} from './preview-pointer.mjs'

const work=realpathSync.native(mkdtempSync(join(tmpdir(),'RumeQA-')))
writeFileSync(join(work,'.rume-qa'),'synthetic')
mkdirSync(join(work,'qa-evidence'),{recursive:true})
const fixture=await startQaLoopback(work)
const root=join(work,'Programs','RumePreview'),home=join(work,'RumePreview','data')
// Redacted path identity evidence: only hashed canonical paths and basenames
// are retained, so the short/long-alias hypothesis is testable without
// exposing the runner username or any owner secret.
const pathEvidence=async(label)=>{
 const {createHash}=await import('node:crypto')
 const {realpathSync}=await import('node:fs')
 const {basename,dirname,join:join2}=await import('node:path')
 const pointer=join2(root,'current.txt')
 const value=existsSync(pointer)?readFileSync(pointer,'utf8').trim():''
 let canonical=''
 try{canonical=realpathSync(value)}catch{}
 writeFileSync(join(work,'qa-evidence',`path-${label}.json`),JSON.stringify({pointerPresent:!!value,pointerSha256:createHash('sha256').update(value).digest('hex'),canonicalSha256:createHash('sha256').update(canonical).digest('hex'),pointerBase:basename(value),canonicalBase:basename(canonical),pointerParentSha256:createHash('sha256').update(dirname(value)).digest('hex'),canonicalParentSha256:createHash('sha256').update(dirname(canonical)).digest('hex')},null,2))
}
await pathEvidence('before-legacy-update')
const env={...process.env,HABIFF_RUME_HOME:home,HABIFF_RUME_HOST:'127.0.0.1',RUME_REQUIRE_FIXTURE:'1',HABIFF_RUME_QA:work,HABIFF_RUME_PROFILE:join(work,'RumePreview'),HABIFF_RUME_UPDATE_CHECK:'0',CI:'true'}
assert.equal(env.RUME_QA_CONTINUITY_NATIVE,'1','native continuity gate must be explicitly enabled')
const active=()=>readFileSync(join(root,'current.txt'),'utf8').trim()
const runtime=()=>join(active(),'runtime','node.exe')
const bin=()=>join(active(),'app','bin','habiff-rume.mjs')
const load=name=>import(pathToFileURL(join(active(),'app','src',name+'.mjs')).href)
let evidenceIndex=0
const run=async(file,args,options={})=>{
 try { return await qaCommand(file,args,{cwd:work,env,secrets:()=>existsSync(join(home,'config.json'))?currentSecrets():[],...options}) }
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
const currentSecrets=()=>[cfg().ownerToken,cfg().agentKey,...Object.values(cfg().agentKeys||{})]
const waitReady=async()=>{
 const {RumeClient}=await load('client')
 client=new RumeClient(cfg())
 for(let i=0;i<150;i++){
  try{const health=await client.health();if(health.ok)return health}catch{}
  await delay(100)
 }
 throw new Error('installed server did not become healthy')
}
const start=async()=>{
 assert.equal(running,undefined)
 const {resolveQaConnector}=await load('qa-mode')
 assert.equal(resolveQaConnector(env,{home,profile:env.HABIFF_RUME_PROFILE}).syntheticOrigin,fixture.origin)
 await run(runtime(),[bin(),'start','--json','--no-open'])
 running=true
 await waitReady()
}
const stop=async()=>{
 if(!running)return
 await run(runtime(),[bin(),'stop','--json'])
 running=undefined
}
try{
 execFileSync(join(DIST,'previous-setup','PreviousFixture.exe'),['--test-install'],{cwd:work,env,timeout:120000})
 const originalCanonical=canonicalizePreviewPointer(join(root,'current.txt'))
 assert.equal(JSON.parse(readFileSync(join(originalCanonical,'app','package.json'))).version,'0.4.0')
 const {ensureConfig}=await load('config')
 ensureConfig({home,host:'127.0.0.1',env})
 await start()
 assert.equal((await client.health()).version,'0.4.0')
 await client.register({name:'helper'})
 const message=await client.request('POST','/api/messages',{body:{text:'update keeps data',channel:'general',from:'helper'},auth:'agent'})
 const saved={ownerToken:cfg().ownerToken,agentKey:cfg().agentKey,url:cfg().url,messageId:message.message.id}
 const expected=(name)=>JSON.parse(readFileSync(join(DIST,name,'receipt.json'),'utf8'))
 const expectedCurrent=expected('private-preview'),expectedPrevious=expected('previous-setup'),expectedRollback=expected('rollback-setup')
 const rollbackInstaller=join(DIST,'rollback-setup','Rume-Preview-Setup.exe')
 // The genuine 0.4.0 updater must roll back through the repaired installer
 // before the same genuine 0.4.0 app upgrades to the 0.4.1 bridge.
 canonicalizePreviewPointer(join(root,'current.txt'))
 const legacyRollback=JSON.parse((await run(runtime(),[bin(),'update','--json','--from',rollbackInstaller,'--checksum',expectedRollback.sha256],{allowExit1:true})).stdout)
 assert.deepEqual({ok:legacyRollback.ok,updated:legacyRollback.updated,rolledBack:legacyRollback.rolledBack,reason:legacyRollback.reason},{ok:false,updated:false,rolledBack:true,reason:'doctor reported a failure'})
 canonicalizePreviewPointer(join(root,'current.txt'))
 assert.equal(JSON.parse(readFileSync(join(active(),'app','package.json'))).version,'0.4.0')
 await waitReady()
 assert.equal((await client.health()).version,'0.4.0')
 assert.equal((await client.search({query:'update keeps data'})).results[0].id,saved.messageId)
 console.log('PASS genuine 0.4.0 updater rolls back through repaired bridge')
 const installer=join(DIST,'private-preview','Rume-Preview-Setup.exe')
 canonicalizePreviewPointer(join(root,'current.txt'))
 const result=JSON.parse((await run(runtime(),[bin(),'update','--json','--from',installer,'--checksum',expectedCurrent.sha256])).stdout)
 assert.deepEqual({ok:result.ok,updated:result.updated,rolledBack:result.rolledBack===true}, {ok:true,updated:true,rolledBack:false})
 assert.equal(result.updated,true)
 assert.equal(JSON.parse(readFileSync(join(active(),'app','package.json'))).version,'0.4.1')
 canonicalizePreviewPointer(join(root,'current.txt'))
 assert.notEqual(active(),originalCanonical,'installed pointer must advance to the 0.4.1 GUID directory')
 assert.match(active(),/[0-9a-f]{32}$/i)
 await waitReady()
 assert.equal((await client.health()).version,'0.4.1')
 assert.equal((await client.search({query:'update keeps data'})).results[0].id,saved.messageId)
 assert.deepEqual({ownerToken:cfg().ownerToken,agentKey:cfg().agentKey,url:cfg().url},{ownerToken:saved.ownerToken,agentKey:saved.agentKey,url:saved.url})
 console.log('PASS actual 0.4.0 to 0.4.1 update, health reconnect, same data and keys')
 // The installed candidate, not just a checkout, owns this connector process.
 // Its HarnessClient calls the real installed loopback server through the
 // same HTTP contract used by a consumer harness. No external provider.
 const {HarnessClient}=await load('harness-client')
 const owner=new (await load('client')).RumeClient({url:cfg().url,ownerToken:cfg().ownerToken})
 const agentName='continuity-fixture'
 const keyResult=await run(runtime(),[bin(),'key','create',agentName,'--json'])
 const keyResponse=JSON.parse(redactQaText(keyResult.stdout.split('\n')[0],currentSecrets()))
 assert.equal(keyResponse.name,agentName)
 assert.equal(keyResponse.key,'[redacted]','key must not be printed or retained in logs')
 const fixtureAgentKey=cfg().agentKeys?.[agentName]
 assert.equal(typeof fixtureAgentKey,'string')
 assert.equal(keyResult.stdout.includes(fixtureAgentKey),false,'CLI JSON must redact the new agent key')
 const updatedConfig=cfg()
 assert.equal(updatedConfig.agentKeys[agentName],fixtureAgentKey)
 await stop()
 await start()
 const created=await owner.harnessOwner('register',{agent:agentName,capabilities:['receipt.sum'],ttlMs:3600000})
 assert.equal(created.connector.agent,agentName)
 const credential={connectorId:created.connector.id,secret:created.secret}
 assert.equal(created.connector.secret,undefined)
 const connector=new HarnessClient({url:cfg().url,agentKey:fixtureAgentKey,...credential})
 const connected=await connector.connect()
 assert.equal(connected.agent,agentName)
 const task=(await owner.task({action:'create',id:'continuity-restart',to:agentName,capabilityScope:['receipt.sum'],payload:{cents:[100,250]},requiresApproval:false})).task
 const originalAttempt=task.attemptId
 const events=await connector.poll({wait:0})
 assert.equal(events.length,1)
 assert.equal(events[0].taskId,'continuity-restart')
 await connector.ack(events[0])
 await connector.start(events[0])
 connector.close()
 await stop()
 await start()
 const persisted=(await owner.task({action:'get',id:'continuity-restart'})).task
 assert.equal(persisted.state,'unknown')
 assert.equal(persisted.attemptId,originalAttempt)
 const resumed=new HarnessClient({url:cfg().url,agentKey:fixtureAgentKey,...credential})
 await resumed.connect()
 assert.deepEqual(await resumed.poll({wait:0}),[],'installed reconnect must not replay started work')
 const reconciled=await resumed.complete(events[0],{note:'installed continuity reconciled'},'continuity-restart-result')
 assert.equal(reconciled.state,'completed')
 assert.deepEqual(await resumed.poll({wait:0}),[],'installed reconciled work must not replay')
 assert.equal((await owner.task({action:'get',id:'continuity-restart'})).task.state,'completed')
 assert.equal(JSON.parse(readFileSync(join(home,'rume-data.json'),'utf8')).harnessDeliveries.length,1)
 resumed.close()
 console.log('PASS installed native harness reconnect: started outcome unknown, no replay, one reconciliation')
 await stop()
 // Continue the existing forced rollback path with the same persisted
 // consumer task and receipt. The installer already advanced from 0.4.0.
 // The repaired 0.4.1 updater must roll back from the QA-only target.
 canonicalizePreviewPointer(join(root,'current.txt'))
 const rolled=JSON.parse((await run(runtime(),[bin(),'update','--json','--from',rollbackInstaller,'--checksum',expectedRollback.sha256],{allowExit1:true})).stdout)
 assert.deepEqual({ok:rolled.ok,updated:rolled.updated,rolledBack:rolled.rolledBack,reason:rolled.reason},{ok:false,updated:false,rolledBack:true,reason:'doctor reported a failure'})
 assert.equal(rolled.targetVersion,'0.4.2-rollback.1')
 assert.equal(JSON.parse(readFileSync(join(active(),'app','package.json'))).version,'0.4.1')
 await waitReady()
 assert.equal((await client.health()).version,'0.4.1')
 assert.equal((await client.search({query:'update keeps data'})).results[0].id,saved.messageId)
 assert.deepEqual({ownerToken:cfg().ownerToken,agentKey:cfg().agentKey,url:cfg().url},{ownerToken:saved.ownerToken,agentKey:saved.agentKey,url:saved.url})
 console.log('PASS forced target doctor failure restores 0.4.1, health reconnect and same data')
 await pathEvidence('after-legacy-update')
 await pathEvidence('after-rollback')
 writeFileSync(join(work,'update-receipt.json'),JSON.stringify({updated:result,rollback:rolled,finalVersion:'0.4.1',currentInstaller:expectedCurrent,previousInstaller:expectedPrevious,legacyRollback,rollbackInstaller:expectedRollback,installerTargetVersion:result.targetVersion,rollbackTargetVersion:rolled.targetVersion,syntheticOriginProvisioned:true,qaOutsideInstalledApps:true,legacyBridge:{appCommit:'e921b0674bc69aa7b220da5805f86995afec6f8b',appTree:'f08a7b500292fa96b0a2979e29c55f02134d93a1',installerCommit:expectedPrevious.installerCommit,installerTree:expectedPrevious.installerTree,legacyRollback:legacyRollback.rolledBack===true}},null,2))
 await stop()
}finally{
 await stop()
 await fixture.close()
}
