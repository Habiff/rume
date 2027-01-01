// Platform webview host boundary for Rume.
// Native launchers implement this adapter with WebView2, WKWebView, or
// WebKitGTK. It is deliberately separate from lifecycle logic so tests can
// prove the desktop shell never falls back to a default browser.

const SUPPORTED = new Set(['win32', 'darwin', 'linux'])

export function platformWebviewKind(platform = process.platform) {
  if (platform === 'win32') return 'webview2'
  if (platform === 'darwin') return 'wkwebview'
  if (platform === 'linux') return 'webkitgtk'
  return 'unsupported'
}

export function assertSupportedWebview(platform = process.platform) {
  if (!SUPPORTED.has(platform)) {
    throw new Error(`Rume desktop is not supported on ${platform}.`)
  }
  return platformWebviewKind(platform)
}

export function createWebviewContract(adapter) {
  if (!adapter || typeof adapter.create !== 'function' || typeof adapter.load !== 'function') {
    throw new Error('A webview adapter with create/load is required.')
  }
  return Object.freeze({
    kind: adapter.kind || 'synthetic',
    create: (...args) => adapter.create(...args),
    load: (...args) => adapter.load(...args),
    show: (...args) => adapter.show?.(...args),
    hide: (...args) => adapter.hide?.(...args),
    close: (...args) => adapter.close?.(...args),
    onClose: (...args) => adapter.onClose?.(...args),
  })
}

export function isSafeWebviewNavigation(url, { allowExternal = false } = {}) {
  try {
    const parsed = new URL(String(url))
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    if (allowExternal) return true
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    return host === 'localhost' || host === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  } catch {
    return false
  }
}
