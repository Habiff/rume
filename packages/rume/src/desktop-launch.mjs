#!/usr/bin/env node
// Rume desktop launcher entrypoint. Intended to be executed by the bundled
// runtime from a native platform package. It requires a real platform webview
// adapter module; it never falls back to opening the system browser.
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createDesktopShell } from './desktop-shell.mjs'
import { createWebviewContract, assertSupportedWebview } from './desktop-webview.mjs'
import { createNativeWebviewAdapter, resolveNativeHost } from './native-webview-adapter.mjs'

function fail(message, code = 1) {
  console.error(message)
  process.exit(code)
}

function hasValue(value) {
  return typeof value === 'string' && value.trim().length > 0
}

export function resolveRuntime({ env = process.env, platform = process.platform, root } = {}) {
  const base = root || resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const candidates = [
    env.HABIFF_RUME_NODE,
    platform === 'win32' ? join(base, '..', 'runtime', 'node.exe') : join(base, '..', 'runtime', 'node'),
    platform === 'win32' ? join(base, 'runtime', 'node.exe') : null,
    join(base, 'runtime', 'bin', 'node'),
    join(base, 'runtime', 'node'),
    platform === 'win32' ? join(base, 'runtime', 'bin', 'node.exe') : null,
  ].filter(hasValue)
  const runtime = candidates.find(candidate => existsSync(candidate))
  if (!runtime) {
    throw new Error(`Rume's bundled Node runtime is missing under ${join(base, 'runtime')}.`)
  }
  return runtime
}

export function resolveAdapterModule({ env = process.env, platform = process.platform, root } = {}) {
  const base = root || resolve(dirname(fileURLToPath(import.meta.url)), '..')
  if (env.HABIFF_RUME_WEBVIEW_ADAPTER) {
    if (!existsSync(env.HABIFF_RUME_WEBVIEW_ADAPTER)) {
      throw new Error(`Rume's webview adapter is missing: ${env.HABIFF_RUME_WEBVIEW_ADAPTER}`)
    }
    return env.HABIFF_RUME_WEBVIEW_ADAPTER
  }
  const host = resolveNativeHost({ env, platform })
  return host.command + (host.args.length ? ` ${host.args.join(' ')}` : '')
}

async function loadAdapter(path) {
  const module = await import(pathToFileURL(path).href)
  const adapter = module.default || module.createWebviewAdapter?.()
  if (!adapter || typeof adapter.create !== 'function' || typeof adapter.load !== 'function') {
    throw new Error('The platform webview adapter must export create/load (default or createWebviewAdapter).')
  }
  return createWebviewContract(adapter)
}

export async function launchDesktop({
  env = process.env,
  platform = process.platform,
  root,
  home = env.HABIFF_RUME_HOME,
  servePath,
  port,
  host,
} = {}) {
  if (!home) throw new Error('HABIFF_RUME_HOME is required for the desktop shell.')
  const base = root || resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const resolvedServe = servePath || join(base, 'src', 'serve.mjs')
  if (!existsSync(resolvedServe)) {
    throw new Error(`Rume's bundled server entry is missing: ${resolvedServe}`)
  }
  const runtime = resolveRuntime({ env, platform, root: base })
  let adapterPath
  let webview
  if (env.HABIFF_RUME_WEBVIEW_ADAPTER) {
    adapterPath = resolveAdapterModule({ env, platform, root: base })
    webview = await loadAdapter(adapterPath)
  } else {
    const native = createNativeWebviewAdapter({ env, platform, readyTimeoutMs: 15000 })
    adapterPath = `${native.host.source}:${native.host.command}`
    webview = createWebviewContract(native.adapter)
  }
  const kind = assertSupportedWebview(platform)
  const shell = createDesktopShell({
    home,
    servePath: resolvedServe,
    host,
    port,
    env,
    webview,
    runtimePath: runtime,
    onEvent: event => {
      if (env.HABIFF_RUME_DESKTOP_DEBUG === '1') {
        console.error(JSON.stringify(event))
      }
    },
  })
  let state
  try { state = await shell.start() } catch (error) {
    await shell.stop()
    throw error
  }
  return { shell, state, kind, runtime, adapterPath }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    const launched = await launchDesktop()
    if (process.env.HABIFF_RUME_DESKTOP_DEBUG === '1') {
      console.error(JSON.stringify({
        ok: true,
        kind: launched.kind,
        runtime: launched.runtime,
        adapter: launched.adapterPath,
        state: launched.state,
      }))
    }
    // Keep the process alive while the platform event loop/webview exists.
    // Native adapters own the window loop; the Node process remains the local
    // service supervisor until the user exits.
    await launched.shell.waitForClose()
    await launched.shell.stop()
  } catch (error) {
    fail(`Rume desktop could not start: ${error?.message || error}`)
  }
}
