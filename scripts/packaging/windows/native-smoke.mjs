import {execFileSync,spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {mkdtempSync,readFileSync,writeFileSync,renameSync,mkdirSync,readdirSync,existsSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {DIST, ROOT, packageVersion} from '../common.mjs'
import {installPlan} from '../../../packages/rume/src/update.mjs'
import {assertCustomerPayload} from './payload-guard.mjs'
const work=mkdtempSync(join(tmpdir(),'RumeQA-'))
const root=join(work,'Programs','RumePreview'), home=join(work,'RumePreview','data')
const trap=join(work,'not-preview')
mkdirSync(trap); writeFileSync(join(trap,'sentinel'),'untouched')
writeFileSync(join(work,'.rume-qa'),'synthetic')
writeFileSync(join(work,'agent-mail-token'),crypto.randomUUID())
const nativeDirs=readdirSync(DIST).filter(n=>n.startsWith('native-')&&existsSync(join(DIST,n,'stage','app','src'))).sort()
assert.ok(nativeDirs.length,'staged customer payload not found')
const staged=join(DIST,nativeDirs.at(-1),'stage')
assert.ok(assertCustomerPayload(staged) > 0)
const fixturePath=join(ROOT,'scripts','packaging','windows','test-fixtures','agent-mail-fixture.mjs')
const fixture=spawn(process.execPath,[fixturePath],{cwd:work,env:{...process.env,HABIFF_RUME_QA:work},stdio:['ignore','pipe','inherit']})
try {
let fixtureOutput=''
fixture.stdout.on('data',chunk=>{fixtureOutput+=chunk})
let fixtureUrl=''
for(let i=0;i<100;i++) {
  try { fixtureUrl=JSON.parse(fixtureOutput).url; if(fixtureUrl) break } catch {}
  await delay(50)
}
assert.ok(fixtureUrl,'synthetic loopback MCP did not start')
const fixtureOrigin=new URL(fixtureUrl)
assert.equal(fixtureOrigin.protocol,'http:')
assert.equal(fixtureOrigin.hostname,'127.0.0.1')
assert.match(fixtureOrigin.pathname,/^\/mcp\/?$/)
writeFileSync(join(work,'agent-mail-origin'),fixtureUrl)
const opts={cwd:work,env:{...process.env,HABIFF_RUME_HOME:trap,RUME_REQUIRE_FIXTURE:'1'},timeout:120000}
const qaEnv = () => ({...opts.env})

const active=()=>readFileSync(join(root,'current.txt'),'utf8')
const version=()=>JSON.parse(readFileSync(join(active(),'app','package.json'))).version
const load=name=>import(pathToFileURL(join(active(),'app','src',name+'.mjs')).href)
const link=()=>readFileSync(join(root,'Rume Preview.lnk'))
execFileSync(join(DIST,'legacy-setup','LegacyFixture.exe'),['--test-install'],opts)
const old=active(), prior=link()
assert.equal(version(),'0.2.0')
const {startRumeServer}=await load('server')
const {ensureConfig}=await load('config')
const server=await startRumeServer({home,host:'127.0.0.1',port:0,env:{},ownerToken:crypto.randomUUID(),agentKey:crypto.randomUUID()})
await server.close()
const cfg=ensureConfig({home,host:'127.0.0.1',port:server.port,env:{}})
const legacy=()=>startRumeServer({...cfg,version:undefined,home,env:{}})
const {RumeClient:Legacy}=await load('client')
const client=new Legacy(cfg)
const post=(c,path,body)=>c.request('POST',path,{body,auth:'agent'})
let before
const seed=await legacy()
try {
  assert.equal(seed.version,'0.2.0')
  await post(client,'/api/agents/register',{name:'helper'})
  await post(client,'/api/agents/register',{name:'archive'})
  await post(client,'/api/messages',{from:'helper',text:'@archive legacy fixture',channel:'general'})
  before=(await client.search({query:'legacy fixture'})).results
  assert.equal(before.length,1)
  assert.equal(before[0].text,'@archive legacy fixture')
} finally {await seed.close()}
const [step]=installPlan({kind:'native',platform:'win32',source:join(DIST,'private-preview','Rume-Preview-Setup.exe')})
const update=()=>execFileSync(step.command,step.args,opts)
const fail=join(work,'fail-activation'); writeFileSync(fail,'after pointer switch')
assert.throws(update,e=>e.status===1)
assert.equal(active(),old); assert.deepEqual(link(),prior)
await delay(100) // Let closed legacy HTTP connections drain before reusing the same port.
const restored=await legacy()
try {
  assert.equal(restored.version,'0.2.0')
  const after=(await client.search({query:'legacy fixture'})).results
  assert.deepEqual(after, before)
  const pending=await client.inbox({agent:'archive'})
  assert.equal(pending.count,1)
  assert.equal(pending.messages[0].id,before[0].id)
  assert.equal(pending.messages[0].text,before[0].text)
  console.log('PASS restored legacy inbox matches pre-upgrade message')
} finally {await restored.close()}
renameSync(fail,fail+'.done')
const expectedVersion=packageVersion()
update(); assert.notEqual(active(),old); assert.equal(version(),expectedVersion); assert.notDeepEqual(link(),prior)
console.log(`PASS 0.2.0 legacy server, failed activation rollback, silent ${expectedVersion} switch`)
assert.equal(version(),expectedVersion)
const {RumeClient}=await load('client')
const agent=new RumeClient(cfg)
let queuedId, savedPickup
let connectorCalls=0
for(const phase of ['send','reply','resume','connector']) {
  writeFileSync(join(work,'phase'),phase)
  rmSync(join(work,'agent-mail-receipt.json'),{force:true})
  const child=spawn(join(active(),'Rume.exe'),['--test-room'],{...opts,env:qaEnv(phase),stdio:'ignore'})
  const done=once(child,'exit')
  if(phase==='reply') {
    let ready=false
    for(let i=0;i<120;i++) {
      try {await agent.request('GET','/api/health',{auth:'none'});ready=true;break} catch(e){if(e.code!=='network') throw e}
      await delay(200)
    }
    assert.ok(ready)
    const inbox=await agent.inbox({agent:'helper'})
    assert.equal(inbox?.count,1);assert.equal(inbox.messages[0].text,'@helper private test')
    await post(agent,'/api/messages',{text:'Synthetic pickup',from:'helper',replyTo:inbox.messages[0].id})
    assert.equal((await agent.inbox({agent:'helper'})).count,0)
  }
  assert.equal((await done)[0],0)
  assert.equal(readFileSync(join(work,phase+'.ok'),'utf8'),'visible')
  assert.deepEqual(readdirSync(trap),['sentinel']);assert.equal(readFileSync(join(trap,'sentinel'),'utf8'),'untouched')
  const room=JSON.parse(readFileSync(join(home,'rume-data.json'),'utf8')).practice
  assert.equal(room.messages.length,1)
  const [note]=room.messages
  assert.equal(note.text,'Offline note')
  if(phase==='send') {
    assert.ok(note.id); queuedId=note.id
    assert.equal(note.reply,null);assert.equal(room.receipts.length,0)
  } else {
    assert.equal(note.id,queuedId);assert.equal(room.receipts.length,1)
    const [receipt]=room.receipts
    assert.ok(receipt.id);assert.equal(receipt.messageId,queuedId)
    assert.equal(receipt.recipient,'practice-helper')
    assert.equal(note.reply,'Practice helper received: Offline note')
    if(phase==='reply') savedPickup=room
    else {
      assert.deepEqual(room,savedPickup)
      console.log('PASS third installed launch: two reconnects, identical receipt and one reply')
    }
  }
  if(phase==='connector') {
    const receipt=JSON.parse(readFileSync(join(work,'agent-mail-receipt.json'),'utf8'))
    assert.deepEqual(receipt,{calls:1,tool:'fetch_inbox',agent:'rakazo-rume',includeBodies:false,markRead:false})
    connectorCalls++
    console.log('PASS installed synthetic connector: visible form, exact loopback MCP, read-only, cleared authorization')
  }
  console.log('PASS installed WebView2',phase,'isolated home')
}
assert.equal(connectorCalls,1)
console.log('Synthetic polling fixture only; no automatic wake or live harness claim')
} finally {
  // An external fixture keeps Node's event loop alive; the exit event cannot
  // clean it up. Terminate only this test's child, and bound shutdown.
  if (fixture.exitCode === null && fixture.signalCode === null) {
    const closed=once(fixture,'exit')
    let timer
    try {
      fixture.kill('SIGTERM')
      await Promise.race([closed,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('synthetic fixture teardown timed out')),5000)
      })])
    } finally {
      clearTimeout(timer)
      if (fixture.exitCode === null && fixture.signalCode === null) fixture.kill('SIGKILL')
    }
  }
  fixture.stdout?.destroy()
  console.log('PASS synthetic fixture teardown')
}
