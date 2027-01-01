// Desktop shell lifecycle and truthfulness regressions.
// Synthetic loopback and webview only: no real provider, account, or browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  createDesktopShell,
  redactedRoomUrl,
  safeRoomUrl,
} from '../src/desktop-shell.mjs'
import {
  isSafeWebviewNavigation,
  platformWebviewKind,
} from '../src/desktop-webview.mjs'
import { ensureConfig } from '../src/config.mjs'
import { startRumeServer } from '../src/server.mjs'
import { RumeClient } from '../src/client.mjs'

const SERVE = fileURLToPath(new URL('../src/serve.mjs', import.meta.url))
const OWNER = 'desktop-test-owner-token'

function fakeWebview() {
  const state = { created: 0, loaded: [], shown: 0, hidden: 0, closed: 0, handlers: [] }
  return {
    state,
    async create({ title }) {
      await new Promise(resolve => setImmediate(resolve))
      state.created += 1
      state.title = title
      return { id: 'synthetic-webview' }
    },
    async load(view, url) {
      assert.equal(view.id, 'synthetic-webview')
      state.loaded.push(url)
    },
    async show() { state.shown += 1 },
    async hide() { state.hidden += 1 },
    async close() { state.closed += 1 },
    onClose(view, handler) { state.handlers.push(handler) },
  }
}

function syntheticChild() {
  const handlers = {}
  return {
    pid: 424242,
    unref() { this.unrefCalled = true },
    kill(signal) {
      this.killed = signal
      setImmediate(() => {
        this.exitCode = 0
        handlers.exit?.(0, signal)
      })
    },
    once(event, fn) { handlers[event] = fn },
  }
}

test('desktop shell refuses non-local or credential-bearing navigation', () => {
  assert.equal(safeRoomUrl('http://127.0.0.1:4177/#secret'), 'http://127.0.0.1:4177/#secret')
  assert.throws(() => safeRoomUrl('https://example.com/#secret'), /loopback/)
  assert.throws(() => safeRoomUrl('file:///tmp/rume'), /HTTP/)
  assert.throws(() => safeRoomUrl('http://user:pass@127.0.0.1/#secret'), /Credentials/)
  assert.equal(redactedRoomUrl('http://127.0.0.1:4177/#owner'), 'http://127.0.0.1:4177/#[redacted]')
  assert.equal(isSafeWebviewNavigation('http://127.0.0.1:4177/'), true)
  assert.equal(isSafeWebviewNavigation('https://example.com/'), false)
  assert.equal(isSafeWebviewNavigation('javascript:alert(1)'), false)
})

test('webview kinds map to actual platform engines', () => {
  assert.equal(platformWebviewKind('win32'), 'webview2')
  assert.equal(platformWebviewKind('darwin'), 'wkwebview')
  assert.equal(platformWebviewKind('linux'), 'webkitgtk')
  assert.equal(platformWebviewKind('freebsd'), 'unsupported')
})

test('desktop shell starts a background service, loads production UI in webview, and stops it', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-shell-'))
  const webview = fakeWebview()
  const children = []
  const events = []
  const config = ensureConfig({
    home,
    env: {},
    port: 39000 + Math.floor(Math.random() * 1000),
    host: '127.0.0.1',
  })
  const shell = createDesktopShell({
    home,
    servePath: SERVE,
    env: {},
    port: config.port,
    runtimePath: process.execPath,
    webview,
    readinessTimeoutMs: 10000,
    onEvent: event => events.push(event),
    spawnImpl: (command, args, options) => {
      const child = syntheticChild()
      children.push({ command, args, options, child })
      return child
    },
    clientFactory: () => ({
      async health() {
        if (!children.length) throw new Error('service not started')
        return { ok: true, service: 'habiff-rume', instanceId: 'desktop-synthetic-instance' }
      },
      async verifyOwnerIdentity() { return 'desktop-synthetic-instance' },
    }),
  })
  try {
    const state = await shell.start()
    assert.equal(state.service.running, true)
    assert.equal(state.service.startedHere, true)
    assert.equal(state.window.open, true)
    assert.equal(webview.state.created, 1)
    assert.equal(webview.state.shown, 1)
    assert.equal(webview.state.loaded[0], `http://127.0.0.1:${config.port}/#${encodeURIComponent(config.ownerToken)}`)
    assert.equal(children.length, 1)
    assert.equal(children[0].command, process.execPath)
    assert.equal(children[0].args[0], SERVE)
    assert.equal(children[0].options.env.HABIFF_RUME_HOME, home)
    assert.equal(children[0].options.env.HABIFF_RUME_OWNER_TOKEN, config.ownerToken)
    assert.equal(children[0].args.join(' ').includes(config.ownerToken), false)
    assert.equal(children[0].options.stdio[0], 'ignore')
    assert.equal(children[0].child.unrefCalled, true)
    assert.equal(state.capabilities.universalWake, false)
    assert.equal(state.capabilities.taskWake, 'supported-task-callback')
    assert.equal(state.capabilities.pollingFallback, true)
    assert.equal(events.some(event => event.type === 'service-ready'), true)
    assert.equal(events.some(event => event.type === 'room-shown'), true)
    const reused = await shell.show()
    assert.equal(reused.window.open, true)
    assert.equal(children.length, 1)
    const stopped = await shell.stop()
    assert.equal(stopped.service.running, false)
    assert.equal(children[0].child.killed, 'SIGTERM')
    assert.equal(webview.state.closed, 1)
    assert.equal(events.some(event => event.type === 'stopped'), true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('desktop shell reuses and never kills an existing Rume service', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-existing-'))
  const webview = fakeWebview()
  const events = []
  const shell = createDesktopShell({
    home,
    servePath: SERVE,
    env: {},
    port: 39000 + Math.floor(Math.random() * 1000),
    runtimePath: process.execPath,
    webview,
    onEvent: event => events.push(event),
    spawnImpl: () => {
      throw new Error('must not spawn when Rume is already verified')
    },
    clientFactory: () => ({
      async health() { return { ok: true, service: 'habiff-rume', instanceId: 'existing-instance' } },
      async verifyOwnerIdentity() { return 'existing-instance' },
    }),
  })
  try {
    const state = await shell.start()
    assert.equal(state.service.startedHere, false)
    assert.equal(state.service.instanceId, 'existing-instance')
    assert.equal(events.some(event => event.type === 'service-reused'), true)
    await shell.stop()
    assert.equal(events.some(event => event.type === 'service-starting'), false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('desktop shell propagates a missing webview adapter and missing server', () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-missing-'))
  try {
    assert.throws(
      () => createDesktopShell({ home, servePath: SERVE, env: {}, runtimePath: process.execPath }),
      /webview adapter/,
    )
    assert.throws(
      () => createDesktopShell({ home, servePath: SERVE, env: {}, webview: fakeWebview(), runtimePath: join(home, 'missing-node') }),
      /bundled Node runtime/,
    )
    assert.throws(
      () => createDesktopShell({ home, servePath: join(home, 'missing.mjs'), env: {}, webview: fakeWebview(), runtimePath: process.execPath }),
      /server entry/,
    )
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('desktop shell with a real background server does not invoke browser open', async () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-real-'))
  const webview = fakeWebview()
  const port = 39000 + Math.floor(Math.random() * 1500)
  const child = (await import('node:child_process')).spawn(
    process.execPath,
    [SERVE, '--port', String(port), '--host', '127.0.0.1'],
    {
      env: {
        PATH: process.env.PATH || '',
        HOME: home,
        HABIFF_RUME_HOME: home,
        HABIFF_RUME_OWNER_TOKEN: OWNER,
      },
      stdio: ['ignore', 'ignore', 'ignore'],
    },
  )
  try {
    const client = new RumeClient({ url: `http://127.0.0.1:${port}`, ownerToken: OWNER })
    let ready = false
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        const health = await client.health()
        if (health?.ok) { ready = true; break }
      } catch {}
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    assert.equal(ready, true)
    const shell = createDesktopShell({
      home,
      servePath: SERVE,
      env: {},
      port,
      runtimePath: process.execPath,
      webview,
      clientFactory: () => new RumeClient({ url: `http://127.0.0.1:${port}`, ownerToken: OWNER }),
    })
    const state = await shell.start()
    assert.equal(state.service.startedHere, false)
    assert.match(webview.state.loaded[0], /^http:\/\/127\.0\.0\.1:\d+\/#[^/]+$/)
    await shell.stop()
    assert.equal(child.exitCode, null)
    assert.equal(child.killed, false)
  } finally {
    if (child.exitCode === null && !child.killed) child.kill('SIGTERM')
    rmSync(home, { recursive: true, force: true })
  }
})
