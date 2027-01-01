import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { DIST } from '../common.mjs'
const work = mkdtempSync(join(tmpdir(), 'Rume private '))
const home = join(work,'profile')
const env = { ...process.env, HABIFF_RUME_HOME:home }
for (const key of ['HABIFF_RUME_WEBVIEW_HOST','HABIFF_RUME_WEBVIEW_ADAPTER','HABIFF_RUME_NODE']) assert.ok(!env[key])
const install = name => {
  const cwd = join(work,name)
  mkdirSync(cwd)
  execFileSync(join(DIST,'private-preview','Rume-Preview-Setup.exe'),['--test-install'],{env,cwd,timeout:120000})
  return readFileSync(join(cwd,'installed','current.txt'),'utf8')
}
const first = install('first')
async function start(dir) {
  const load = name => import(pathToFileURL(join(dir,'app','src',name+'.mjs')).href)
  const {launchDesktop} = await load('desktop-launch')
  const {shell,kind,state,adapterPath} = await launchDesktop({home,env,host:'127.0.0.1',port:46178})
  try {
    assert.equal(kind,'webview2')
    assert.match(adapterPath,/^bundled-webview2:/)
    assert.ok(state.window.open && state.service.startedHere)
    const {RumeClient} = await load('client')
    const cfg = JSON.parse(readFileSync(join(home,'config.json'),'utf8'))
    const client = new RumeClient(cfg)
    const agent = (path,body) => client.request('POST',path,{body,auth:'agent'})
    await agent('/api/agents/register',{name:'helper'})
    if (dir === first && !message) {
      const sent = await client.request('POST','/api/messages',{auth:'owner',body:{text:'@helper private test',channel:'general'}})
      message = sent.message.id
      assert.ok(message)
    } else {
      const inbox = await client.inbox({agent:'helper'})
      assert.equal(inbox.count,dir === first ? 0 : 1)
      if (dir !== first) {
        assert.equal(inbox.messages[0].id,message)
        await agent('/api/messages',{text:'Test received',from:'helper',replyTo:message})
      }
    }
  } finally { await shell.stop() }
}
let message
await start(first)
await start(install('second'))
await start(first)
console.log('PASS: installed WebView2 composer, restart, pickup, reply, same-build switchback without redelivery')
