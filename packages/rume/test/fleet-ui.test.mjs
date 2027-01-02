import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
test('connector browser code never stores authorization or uses non-fixed endpoint',()=>{
  const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
  const block=app.slice(app.indexOf('function setupConnector()'),app.indexOf('setupConnector()\n',app.indexOf('function setupConnector()')))
  assert.ok(block.includes('signal'))
  assert.ok(block.includes('token.value = \'\''))
  assert.ok(!/localStorage|sessionStorage/.test(block))
  assert.ok(block.includes('agent:chosen'))
  assert.ok(block.includes('identity changed') || block.includes('Identity changed'))
})
