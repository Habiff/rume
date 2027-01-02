import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deliveryStatusForOwner } from '../src/delivery-status.mjs'
import { createNativeWebviewAdapter } from '../src/native-webview-adapter.mjs'
import { rollbackPlan, uninstallPlan, windowsConsumerRecipe } from '../../../scripts/packaging/windows/consumer-recipe.mjs'

const iss = readFileSync(join(import.meta.dirname, '..', '..', '..', 'scripts', 'packaging', 'windows', 'rume.iss'), 'utf8')

test('Windows recipe keeps a distinct identity and retains room data across uninstall and rollback', () => {
  assert.match(iss, /AppId=\{\{8C5C39E5-F548-4A4A-86E6-F0C65B0A3D11\}/)
  assert.match(iss, /UninstallDelete\]\r?\nType: filesandordirs; Name: "\{app\}"/)
  assert.equal(iss.includes('%USERPROFILE%\\.habiff-rume'), true)
  assert.equal(iss.includes('UninstallDelete') && iss.includes('Name: "%USERPROFILE%'), false)
  const uninstall = uninstallPlan()
  assert.deepEqual(uninstall.delete, ['{app}'])
  assert.deepEqual(uninstall.retain, ['%USERPROFILE%\\.habiff-rume'])
  const rolled = rollbackPlan(['rume.exe'], ['rume.exe.partial'])
  assert.deepEqual(rolled.restore, ['rume.exe'])
  assert.equal(rolled.retainUserData, true)
  assert.equal(rolled.discard.includes('%USERPROFILE%\\.habiff-rume'), false)
})

test('Windows launcher double reconnects and reports real delivery status', async () => {
  const calls = []
  function spawnImpl() {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = {
      writable: true,
      write(line) {
        const message = JSON.parse(String(line))
        calls.push(message.method)
        queueMicrotask(() => child.stdout.emit('data', Buffer.from(`${JSON.stringify({ id: message.id, result: { ok: true } })}\n`)))
        return true
      },
    }
    child.kill = () => true
    queueMicrotask(() => child.stdout.emit('data', Buffer.from('{"event":"ready"}\n')))
    return child
  }
  const env = { HABIFF_RUME_WEBVIEW_HOST: 'C:\\Program Files\\Rume\\webview2-host.exe' }
  for (const pass of [1, 2]) {
    const created = createNativeWebviewAdapter({ platform: 'win32', env, spawnImpl })
    await created.adapter.create({ pass })
    await created.adapter.load('room', 'http://127.0.0.1:9')
    await created.adapter.close('room')
  }
  assert.deepEqual(calls, ['create', 'load', 'close', 'create', 'load', 'close'])
  assert.deepEqual(deliveryStatusForOwner({ state: 'queued', recipientOnline: false }), {
    state: 'Waiting — assistant offline',
    delivered: false,
    reconnect: true,
  })
  assert.equal(JSON.stringify(calls).includes('wake'), false)
})
