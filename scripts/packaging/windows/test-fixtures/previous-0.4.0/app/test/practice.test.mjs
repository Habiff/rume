import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {startRumeServer} from '../src/server.mjs'
test('private practice room: offline send, lost response, restart, one pickup, no agent traffic',async t=>{
 const home=mkdtempSync(join(tmpdir(),'practice-'))
 const start=()=>startRumeServer({home,host:'127.0.0.1',port:0,ownerToken:'practice-owner-test',agentKey:'practice-agent-test',wake:false,updateCheck:false})
 let s=await start()
 t.after(async()=>{await s.close();rmSync(home,{recursive:true,force:true})})
 async function call(action,extra={},status=200,key='practice-owner-test'){
  const r=await fetch(s.url+'/api/practice',{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({action,...extra})})
  assert.equal(r.status,status);return r.json()
 }
 const m={id:'abc-123',text:'Hello'}
 await call('connect',{},403,'practice-agent-test')
 await call('send',m,409)
 await call('connect');await call('disconnect')
 s.store.writeOriginal=s.store.write;s.store.write=()=>{throw Error('disk')}
 await call('send',m,503);s.store.write=s.store.writeOriginal
 assert.deepEqual((await call('state')).messages,[])
 assert.equal((await call('send',m)).messages[0].reply,null)
 await s.close();s=await start()
 assert.equal((await call('state')).connected,false)
 s.store.write=()=>{throw Error('pickup disk failure')}
 await call('connect',{},503);delete s.store.write
 const offline=await call('state');assert.equal(offline.connected,false);assert.deepEqual(offline.receipts,[])
 const [a,b]=await Promise.all([call('connect'),call('connect')]);assert.deepEqual(a,b)
 assert.equal(a.receipts.length,1);assert.equal(a.receipts[0].messageId,m.id);assert.equal(a.receipts[0].recipient,"practice-helper")
 assert.deepEqual(a.messages,[{...m,reply:'Practice helper received: Hello'}])
 await s.close();s=await start();await call('connect')
 assert.deepEqual(await call('send',m),a);await call('send',{...m,text:'changed'},409)
 assert.equal(s.store.data.messages.length,0);assert.equal(s.store.data.deliveries.length,0)
})
