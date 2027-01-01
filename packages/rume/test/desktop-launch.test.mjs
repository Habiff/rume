// Desktop launcher resolution tests. These prove packaged launchers can use
// the bundled runtime and a platform adapter without invoking a browser.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveRuntime,
  resolveAdapterModule,
  launchDesktop,
} from '../src/desktop-launch.mjs'

const REAL_PACKAGE_ROOT = dirname(fileURLToPath(new URL('.', import.meta.url)))
const REAL_RUNTIME = process.env.HABIFF_RUME_NODE || process.execPath

function fixture({ withAdapter = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rume-desktop-launch-'))
  mkdirSync(join(root, 'runtime', 'bin'), { recursive: true })
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'desktop'), { recursive: true })
  writeFileSync(join(root, 'runtime', 'bin', 'node'), '')
  writeFileSync(join(root, 'src', 'serve.mjs'), '')
  if (withAdapter) {
    writeFileSync(join(root, 'desktop', 'linux-webview-adapter.mjs'), `export default {
      kind: 'linux',
      async create() { return { id: 'fixture-webview' } },
      async load() {},
      async show() {},
    }`)
  }
  return root
}

test('desktop launcher resolves bundled runtime and platform adapter', () => {
  const root = fixture()
  try {
    assert.equal(resolveRuntime({ root, platform: 'linux', env: {} }), join(root, 'runtime', 'bin', 'node'))
    assert.equal(
      resolveAdapterModule({ root, platform: 'linux', env: {} }),
      join(root, 'desktop', 'linux-webview-adapter.mjs'),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop launcher fails closed without runtime or platform adapter', () => {
  const root = fixture({ withAdapter: false })
  try {
    rmSync(join(root, 'runtime'), { recursive: true, force: true })
    assert.throws(() => resolveRuntime({ root, platform: 'linux', env: {} }), /bundled Node runtime/)
    assert.throws(() => resolveAdapterModule({ root, platform: 'linux', env: {} }), /platform adapter/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop launcher composes the real shell with a synthetic adapter', async () => {
  const root = fixture()
  const home = mkdtempSync(join(tmpdir(), 'rume-desktop-launch-home-'))
  const adapterPath = join(root, 'desktop', 'linux-webview-adapter.mjs')
  let launched = null
  try {
    launched = await launchDesktop({
      root: REAL_PACKAGE_ROOT,
      home,
      env: {
        PATH: process.env.PATH || '',
        HOME: home,
        HABIFF_RUME_NODE: REAL_RUNTIME,
        HABIFF_RUME_HOME: home,
        HABIFF_RUME_PORT: '39877',
        HABIFF_RUME_WEBVIEW_ADAPTER: adapterPath,
        HABIFF_RUME_DESKTOP_DEBUG: '0',
      },
      platform: 'linux',
    })
    assert.equal(launched.kind, 'webkitgtk')
    assert.equal(launched.state.window.open, true)
    assert.equal(launched.state.service.startedHere, true)
    assert.equal(launched.state.capabilities.universalWake, false)
    assert.equal(launched.state.capabilities.taskWake, 'supported-task-callback')
  } finally {
    if (launched?.shell) await launched.shell.stop()
    rmSync(root, { recursive: true, force: true })
    rmSync(home, { recursive: true, force: true })
  }
})
