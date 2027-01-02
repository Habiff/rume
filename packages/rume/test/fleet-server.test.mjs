import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {startRumeServer} from '../src/server.mjs'

const owner='fleet-owner-test-0123456789'
const agentKey='fleet-agent-test-0123456789'
const start=async (t, syntheticOrigin, fetchImpl)=> {
  const home=mkdtempSync(join(tmpdir(),'fleet-owner-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const server = await startRumeServer({home,host:'127.0.0.1',port:0,ownerToken:owner,agentKey,env:{RUME_REQUIRE_FIXTURE:'1'},wake:false,updateCheck:false,fleetConnector: syntheticOrigin ? {syntheticOrigin, fetchImpl} : {}})
  t.after(()=>server.close())
  return server
}
const post=(url,token,body)=>fetch(url+'/api/connector',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)})

test('owner-only API passes exact loopback synthetic origin; no token/body in response', async t=>{
  const calls=[]
  const fetchImpl=async (url, init)=>{
    calls.push({url,body:JSON.parse(init.body)})
    assert.equal(init.headers.authorization,'Bearer private-test-token')
    const {id,method}=JSON.parse(init.body)
    const result=method==='initialize'?{protocolVersion:'2025-06-18',capabilities:{}}:
      method==='tools/list'?{tools:[{name:'fetch_inbox'}]}:undefined
    if(method==='notifications/initialized') return new Response(null,{status:202})
    if(method==='tools/call') {
      const args=JSON.parse(init.body).params.arguments
      assert.deepEqual(args,{project_key:'/opt/agent-mail/habiff-fleet',agent_name:'rakazo-rume',include_bodies:false,limit:1,mark_read:false})
      return Response.json({jsonrpc:'2.0',id,result:{content:[{type:'text',text:JSON.stringify({messages:[{id:1,subject:'private subject',body:'private body'}],unread_count:1})}]}})
    }
    return Response.json({jsonrpc:'2.0',id,result})
  }
  const origin='http://127.0.0.1:1/mcp/'
  const s=await start(t,origin,fetchImpl)
  const info=await (await post(s.url,owner,{action:'info'})).json()
  assert.deepEqual(info,{service:'synthetic',endpoint:origin,projectKey:'/opt/agent-mail/habiff-fleet',requiresAuthorization:true,messageBodiesRead:false,readOnly:true})
  const res=await post(s.url,owner,{action:'check',endpoint:origin,token:'private-test-token',identity:'rakazo-rume',agent:'rakazo-rume'})
  const text=await res.text()
  assert.equal(res.status,200)
  assert.deepEqual(JSON.parse(text),{ok:true,identity:'rakazo-rume',service:'synthetic',mailCount:1,messageBodyRead:false,unreadCount:1})
  assert.ok(!text.includes('private-test-token'));assert.ok(!text.includes('private body'));assert.ok(!text.includes('private subject'))
  assert.deepEqual(calls.map(x=>x.body.method),['initialize','notifications/initialized','tools/list','tools/call'])
  const denied=await post(s.url,agentKey,{action:'info'})
  assert.equal(denied.status,403)
})
test('real mode has fixed endpoint and rejects synthetic or credential persistence', async t=>{
  const s=await start(t)
  const info=await (await post(s.url,owner,{action:'info'})).json()
  assert.equal(info.endpoint,'http://100.74.192.5:8765/mcp/')
  const res=await post(s.url,owner,{action:'check',endpoint:'http://127.0.0.1:1/mcp/',token:'token',identity:'rakazo-rume',agent:'rakazo-rume'})
  const data=await res.json()
  assert.equal(res.status,403);assert.equal(data.code,'endpoint-not-allowed')
  const mismatch=await post(s.url,owner,{action:'check',endpoint:info.endpoint,token:'token',identity:'rakazo-rume',agent:'other'})
  assert.equal(mismatch.status,403)
})

test('synthetic fetch override cannot reach the real Agent Mail service', async t=>{
  let called = 0
  const home=mkdtempSync(join(tmpdir(),'fleet-real-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const server=await startRumeServer({home,host:'127.0.0.1',port:0,ownerToken:owner,agentKey,wake:false,updateCheck:false,fleetConnector:{fetchImpl:async()=>{called++;throw new Error('must not be called')}}})
  t.after(()=>server.close())
  const res=await post(server.url,owner,{action:'check',endpoint:'http://100.74.192.5:8765/mcp/',token:'x',identity:'rakazo-rume',agent:'rakazo-rume'})
  const data=await res.json()
  assert.equal(res.status,403)
  assert.equal(data.code,'fixture-only')
  assert.equal(called,0)
})
