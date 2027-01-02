import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

// Room stream reconnection is separate from a fresh explicit MCP authorization.
test('room reconnect never silently repeats the connector authorization check',()=>{
  const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
  const setup=app.slice(app.indexOf('function setupConnector()'),app.indexOf('setupConnector()\n',app.indexOf('function setupConnector()')))
  assert.ok(app.includes("setConnection('reconnecting')"))
  assert.ok(app.includes("setConnection('connecting')"))
  assert.ok(setup.includes('form.onsubmit'))
  assert.doesNotMatch(setup,/setInterval|requestSubmit/)
})

test('closing the connector clears its verified receipt until a fresh check',()=>{
  const app=readFileSync(new URL('../public/app.js',import.meta.url),'utf8')
  const setup=app.slice(app.indexOf('function setupConnector()'),app.indexOf('setupConnector()\n',app.indexOf('function setupConnector()')))
  const closeHandler=setup.slice(setup.indexOf("dialog.addEventListener('close'"),setup.indexOf('identity.oninput'))
  assert.ok(closeHandler.includes('result.replaceChildren()'))
})
