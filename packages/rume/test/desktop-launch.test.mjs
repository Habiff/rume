// Desktop launcher resolution tests. These prove packaged launchers can use
// the bundled runtime and a real native webview host without browser fallback.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveRuntime,
  resolveAdapterModule,
  launchDesktop,
} from '../src/desktop-launch.mjs'

const TEST_DIR = dirname(fileURLToPath(import.meta.url))
const REAL_PACKAGE_ROOT = dirname(TEST_DIR)
const REPO_ROOT = join(TEST_DIR, '..', '..', '..')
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

test('desktop launcher resolves bundled runtime and native WebKitGTK host', () => {
  const root = fixture()
  try {
    assert.equal(resolveRuntime({ root, platform: 'linux', env: {} }), join(root, 'runtime', 'bin', 'node'))
    assert.match(
      resolveAdapterModule({ root, platform: 'linux', env: {} }),
      /python3 .*linux-webkitgtk-host\.py$/,
    )
    assert.throws(
      () => resolveAdapterModule({
        root,
        platform: 'linux',
        env: { HABIFF_RUME_WEBVIEW_ADAPTER: join(root, 'missing-adapter.mjs') },
      }),
      /webview adapter/,
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('desktop launcher fails closed without a bundled runtime', () => {
  const root = fixture({ withAdapter: false })
  try {
    rmSync(join(root, 'runtime'), { recursive: true, force: true })
    assert.throws(() => resolveRuntime({ root, platform: 'linux', env: {} }), /bundled Node runtime/)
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

test('desktop package staging includes launcher and native host assets', async () => {
  const { stageApp } = await import('../../../scripts/packaging/common.mjs')
  const stageRoot = mkdtempSync(join(tmpdir(), 'rume-desktop-stage-'))
  try {
    const app = await stageApp(stageRoot)
    for (const file of [
      'app/src/desktop-launch.mjs',
      'app/src/desktop-shell.mjs',
      'app/src/native-webview-adapter.mjs',
      'app/src/webview-process-adapter.mjs',
      'app/desktop/native/linux-webkitgtk-host.py',
      'app/desktop/reference-webview-host.mjs',
      'app/desktop/preview-manifest.json',
      'app/desktop/README.md',
    ]) {
      assert.equal(readFileSync(join(stageRoot, file), 'utf8').length > 0, true, file)
    }
    const manifest = JSON.parse(readFileSync(join(app, 'desktop', 'preview-manifest.json'), 'utf8'))
    assert.equal(manifest.ui.browserFallback, false)
    assert.equal(manifest.capabilityClaims.universalWake, false)
    const pkg = JSON.parse(readFileSync(join(stageRoot, 'app', 'package.json'), 'utf8'))
    assert.equal(pkg.files.includes('desktop'), true)
  } finally {
    rmSync(stageRoot, { recursive: true, force: true })
  }
})

test('CLI exposes a distinct desktop command and does not route it to browser open', async () => {
  const { HELP, __test } = await import('../src/cli.mjs')
  assert.match(HELP, /desktop\s+Open the native desktop webview room/)
  const { execFileSync } = await import('node:child_process')
  const output = execFileSync(process.execPath, ['packages/rume/bin/habiff-rume.mjs', '--help'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  assert.match(output, /desktop\s+Open the native desktop webview room/)
  assert.equal(__test.desktopEntry({ nodePath: '/node', binPath: '/rume.mjs' }).includes('"/rume.mjs" open'), true)
})
