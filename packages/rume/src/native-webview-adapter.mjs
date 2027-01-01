// Real platform webview adapter: spawns a native host process and talks the
// bounded stdio protocol. No browser fallback is allowed.
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createProcessWebviewAdapter } from './webview-process-adapter.mjs'
import { assertSupportedWebview } from './desktop-webview.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = join(HERE, '..', 'desktop')

export function resolveNativeHost({ env = process.env, platform = process.platform } = {}) {
  const kind = assertSupportedWebview(platform)
  if (env.HABIFF_RUME_WEBVIEW_HOST) {
    return { kind, command: env.HABIFF_RUME_WEBVIEW_HOST, args: [], source: 'env' }
  }
  if (platform === 'linux') {
    const host = join(DESKTOP_DIR, 'native', 'linux-webkitgtk-host.py')
    if (!existsSync(host)) throw new Error(`Rume's WebKitGTK host is missing: ${host}`)
    const python = env.HABIFF_RUME_PYTHON || 'python3'
    return { kind, command: python, args: [host], source: 'bundled-webkitgtk' }
  }
  if (platform === 'darwin') {
    const host = join(DESKTOP_DIR, 'native', 'RumeWebviewHost.app', 'Contents', 'MacOS', 'RumeWebviewHost')
    if (!existsSync(host)) throw new Error(`Rume's WKWebView host is missing: ${host}`)
    return { kind, command: host, args: [], source: 'bundled-wkwebview' }
  }
  if (platform === 'win32') {
    const host = join(DESKTOP_DIR, 'native', 'rume-webview2-host.exe')
    if (!existsSync(host)) throw new Error(`Rume's WebView2 host is missing: ${host}`)
    return { kind, command: host, args: [], source: 'bundled-webview2' }
  }
  throw new Error(`Rume desktop is not supported on ${platform}.`)
}

export function createNativeWebviewAdapter(options = {}) {
  const resolved = resolveNativeHost(options)
  const adapter = createProcessWebviewAdapter({
    command: resolved.command,
    args: resolved.args,
    kind: resolved.kind,
    env: options.env || process.env,
    readyTimeoutMs: options.readyTimeoutMs || 10000,
    spawnImpl: options.spawnImpl,
  })
  return { adapter, host: resolved }
}

export default createNativeWebviewAdapter
