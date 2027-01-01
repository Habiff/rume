// Desktop launcher resolution tests. These prove packaged launchers can use
// the bundled runtime and a real native webview host without browser fallback.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, statSync } from 'node:fs'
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

test('desktop launcher resolves the packaged runtime beside the app directory', () => {
  const stage = mkdtempSync(join(tmpdir(), 'rume-desktop-stage-layout-'))
  const app = join(stage, 'app')
  const runtime = join(stage, 'runtime')
  try {
    mkdirSync(app, { recursive: true })
    mkdirSync(runtime, { recursive: true })
    writeFileSync(join(runtime, 'node'), '')
    assert.equal(resolveRuntime({ root: app, platform: 'linux', env: {} }), join(runtime, 'node'))
  } finally {
    rmSync(stage, { recursive: true, force: true })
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

test('native host launchers have executable modes', () => {
  for (const name of ['linux-webkitgtk-host', 'linux-webkitgtk-host.py']) {
    const path = join(REPO_ROOT, 'packages', 'rume', 'desktop', 'native', name)
    assert.equal(Boolean(statSync(path).mode & 0o111), true, name)
  }
})

test('Linux package build tolerates dpkg-only hosts', async () => {
  const { commandAvailable } = await import('../../../scripts/packaging/common.mjs')
  assert.equal(typeof commandAvailable, 'function')
  const build = readFileSync(join(REPO_ROOT, 'scripts', 'packaging', 'build-linux.mjs'), 'utf8')
  const wrapper = readFileSync(join(REPO_ROOT, 'scripts', 'packaging', 'linux-build.mjs'), 'utf8')
  assert.match(build, /if \(formats\.deb\)/)
  assert.match(build, /join\(appDir, 'app', 'desktop', 'native', host\)/)
  assert.match(build, /if \(formats\.rpm\)/)
  assert.match(build, /python3-gi-cairo/)
  assert.match(build, /gir1\.2-webkit2-4\.1/)
  assert.match(wrapper, /error\?\.code !== 'ENOENT'/)
  assert.match(wrapper, /produced no installable artifacts/)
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
  assert.equal(__test.desktopEntry({ nodePath: '/node', binPath: '/rume.mjs' }).includes('"/rume.mjs" desktop'), true)
  const packaged = readFileSync(join(REPO_ROOT, 'scripts', 'packaging', 'linux', 'rume.desktop'), 'utf8')
  assert.match(packaged, /^Exec=\/usr\/bin\/habiff-rume desktop$/m)
})
