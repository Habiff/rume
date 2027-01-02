import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {createFleetConnector, FleetConnectorError, AGENT_MAIL_ENDPOINT} from '../src/fleet-connector.mjs'

async function fixture(t, {deny=false, sse=false, badTool=false, markRead=false}={}) {
  const calls=[]
  const deniedBody=(body,res)=>{res.writeHead(403,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:body.id,error:{code:-32003,message:'denied'}}))}
  const server=createServer((req,res)=>{


    let text=''
    req.on('data', c=>text+=c)
    req.on('end',()=>{
      try {
        if(req.method==='GET') {res.writeHead(405).end();return}
        assert.equal(req.headers.authorization,'Bearer synthetic-token')
        const body=JSON.parse(text);calls.push(body)
        if(deny && body.method==='initialize') {deniedBody(body,res);return}
        let result
        if(body.method==='initialize') {res.setHeader('mcp-session-id','synthetic-session');result={protocolVersion:'2025-06-18',capabilities:{tools:{}}}}
        if(body.method==='tools/list') result={tools:[{name:'fetch_inbox'},{name:'send_message'}]}
        if(body.method==='tools/call') {
          assert.equal(body.params.name,'fetch_inbox')
          const a=body.params.arguments
          if(markRead) assert.equal(a.mark_read,true)
          if(deny) {
            res.writeHead(403,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:body.id,error:{code:-32003,message:'forbidden'}}));return
          }
          assert.deepEqual(a,{project_key:'/opt/agent-mail/habiff-fleet',agent_name:'rakazo-rume',include_bodies:false,limit:1,mark_read:false})
          result=badTool?{content:{}}:{content:[{type:'text',text:JSON.stringify({messages:[{id:7,subject:'private',body:'must not be returned'}]})}]}
        }
        const reply=JSON.stringify({jsonrpc:'2.0',id:body.id,result})
        res.writeHead(200,{'content-type':sse?'text/event-stream':'application/json'})
        res.end(sse?`event: message\ndata: ${reply}\n\n`:reply)
      } catch (error) {res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32603,message:error.message}}))}
    })
  })
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>new Promise(resolve=>server.close(resolve)))
  return {url:`http://127.0.0.1:${server.address().port}/mcp`, calls}
}

const connect=(f, extra={})=>createFleetConnector({endpoint:f.url,token:'synthetic-token',identity:'rakazo-rume',fetchImpl:fetch,syntheticOrigin:f.url,...extra})

for(const sse of [false,true]) test(`read-only synthetic MCP check sse=${sse}`, async t=>{
  const f=await fixture(t,{sse})
  const r=await (await connect(f)).checkInbox()
  assert.deepEqual(r,{ok:true,identity:'rakazo-rume',service:'synthetic',mailCount:1,messageBodyRead:false,unreadCount:null})
  assert.deepEqual(f.calls.map(x=>x.method),['initialize','notifications/initialized','tools/list','tools/call'])
})
test('permission denied is explicit and does not mark or retry', async t=>{
  const f=await fixture(t,{deny:true})
  await assert.rejects(connect(f),e=>e.code==='permission-denied')
  assert.deepEqual(f.calls.map(c=>c.method),['initialize'])
})
test('cannot call outside allowed identity or arbitrary methods', async t=>{
  const f=await fixture(t)
  await assert.rejects(connect(f,{agent:'other'}),e=>e.code==='identity-mismatch')
  const c=await connect(f)
  assert.equal(c.send,undefined);assert.equal(c.execute,undefined);assert.equal(c.fetchInbox,undefined)
  assert.deepEqual(f.calls.filter(x=>x.method==='tools/call'),[])
})
test('bad endpoint, protocol and malformed tool results fail closed', async t=>{
  const bad=await fixture(t,{badTool:true})
  await assert.rejects(createFleetConnector({endpoint:'https://example.com/mcp',token:'x',identity:'rakazo-rume',fetchImpl:async()=>{throw Error('should not fetch')}}),e=>e.code==='endpoint-not-allowed')
  assert.equal(AGENT_MAIL_ENDPOINT,'http://100.74.192.5:8765/mcp/')
  const f=await fixture(t)
  await assert.rejects(createFleetConnector({endpoint:f.url,token:'x',identity:'rakazo-rume',fetchImpl:async()=>({status:200,ok:true,headers:{get:()=> 'application/json'},text:async()=>'{}'})}),e=>e.code==='endpoint-not-allowed')
  const c=await connect(bad)
  await assert.rejects(c.checkInbox(),e=>e.code==='invalid-tool-result')
})
