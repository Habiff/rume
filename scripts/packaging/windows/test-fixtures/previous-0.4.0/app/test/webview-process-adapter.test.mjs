// Process webview adapter regressions.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createProcessWebviewAdapter } from '../src/webview-process-adapter.mjs'

const HOST = fileURLToPath(new URL('./fixtures/reference-webview-host.mjs', import.meta.url))

test('process webview adapter creates, loads, shows, hides, and closes a native host', async () => {
  const adapter = createProcessWebviewAdapter({
    command: process.execPath,
    args: [HOST],
    kind: 'test-native-host',
    readyTimeoutMs: 5000,
  })
  let closed = false
  const view = await adapter.create({ title: 'Rume' })
  assert.deepEqual(view, { view: 'view-1', title: 'Rume' })
  const loaded = await adapter.load(view, 'http://127.0.0.1:4177/#token')
  assert.equal(loaded.loaded, 'http://127.0.0.1:4177/#token')
  assert.deepEqual(await adapter.show(view), { visible: true })
  assert.deepEqual(await adapter.hide(view), { visible: false })
  adapter.onClose(view, () => { closed = true })
  assert.deepEqual(await adapter.close(view), { closed: true })
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(closed, true)
  assert.equal(adapter.diagnostics.closed, true)
  await adapter.dispose()
})

test('process webview adapter fails clearly when the host cannot start', async () => {
  const adapter = createProcessWebviewAdapter({
    command: '/definitely/missing/native-webview-host',
    args: [],
    kind: 'missing-host',
    readyTimeoutMs: 500,
  })
  await assert.rejects(adapter.create({ title: 'Rume' }))
  await adapter.dispose()
})
