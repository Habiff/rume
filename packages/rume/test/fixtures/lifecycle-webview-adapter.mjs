// Process-backed synthetic webview adapter for installed/desktop lifecycle tests.
// It uses the real process adapter and synthetic host process with the same
// create/load/show/close contract as native adapters. No browser is opened.
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createProcessWebviewAdapter } from '../../src/webview-process-adapter.mjs'

const HOST = fileURLToPath(new URL('../../desktop/reference-webview-host.mjs', import.meta.url))
const adapter = createProcessWebviewAdapter({
  command: process.env.HABIFF_RUME_NODE || process.execPath,
  args: [HOST],
  kind: 'synthetic-process-webview',
  env: process.env,
  readyTimeoutMs: 5000,
})

function recordHostPid() {
  const pid = adapter.diagnostics.pid
  if (pid && process.env.HABIFF_RUME_LIFECYCLE_HOST_PID_FILE) {
    writeFileSync(process.env.HABIFF_RUME_LIFECYCLE_HOST_PID_FILE, String(pid))
  }
}

export default {
  kind: adapter.kind,
  async create(options) { const view = await adapter.create(options); recordHostPid(); return view },
  async load(view, url) { const result = await adapter.load(view, url); recordHostPid(); return result },
  show: view => adapter.show(view),
  hide: view => adapter.hide(view),
  close: view => adapter.close(view),
  onClose: (view, handler) => adapter.onClose(view, handler),
  get diagnostics() { return adapter.diagnostics },
}