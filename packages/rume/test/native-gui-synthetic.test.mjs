import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createNativeWebviewAdapter } from '../src/native-webview-adapter.mjs'

function fakeHost(launches) {
  return function spawnImpl(command, args) {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = {
      writable: true,
      write(line) {
        const message = JSON.parse(String(line))
        launches.push({ command, method: message.method, wake: false })
        queueMicrotask(() => child.stdout.emit('data', Buffer.from(`${JSON.stringify({ id: message.id, result: { ok: true } })}\n`)))
        return true
      },
    }
    child.kill = () => { child.emit('exit', 0); return true }
    queueMicrotask(() => child.stdout.emit('data', Buffer.from('{"event":"ready"}\n')))
    return child
  }
}

test('synthetic native host connects, restarts, and does not claim a live wake', async () => {
  const launches = []
  const env = { HABIFF_RUME_WEBVIEW_HOST: '/tmp/rume-synthetic-host' }
  for (const label of ['first', 'restart']) {
    const created = createNativeWebviewAdapter({ platform: 'linux', env, spawnImpl: fakeHost(launches) })
    await created.adapter.create({ label })
    await created.adapter.load('view-1', 'http://127.0.0.1:9')
    await created.adapter.close('view-1')
  }
  assert.deepEqual(launches.map(item => item.method), ['create', 'load', 'close', 'create', 'load', 'close'])
  assert.equal(launches.some(item => item.wake), false)
})
