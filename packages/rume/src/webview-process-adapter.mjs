// Child-process webview adapter for platform-native hosts.
// The host receives bounded commands over stdio JSON-RPC-like messages. The
// owner URL is sent only to the already-spawned native host over a pipe.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'

export function createProcessWebviewAdapter({
  command,
  args = [],
  kind = 'native-webview',
  env = process.env,
  spawnImpl = spawn,
  readyTimeoutMs = 10000,
} = {}) {
  if (!command) throw new Error('A native webview host command is required.')
  let child = null
  let buffer = ''
  let pending = new Map()
  let nextId = 1
  let closeHandler = null
  let closed = false
  let ready = false
  let readyResolve = null
  let readyReject = null
  let stderr = ''

  function settle(message) {
    if (!message || typeof message !== 'object') return
    if (message.event === 'ready') {
      ready = true
      readyResolve?.(message)
      readyResolve = null
      readyReject = null
      return
    }
    if (message.event === 'closed') {
      closed = true
      closeHandler?.(message)
      return
    }
    if (message.id === undefined) return
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    clearTimeout(entry.timer)
    if (message.error) entry.reject(new Error(String(message.error.message || message.error)))
    else entry.resolve(message.result ?? null)
  }

  function onData(chunk) {
    buffer += chunk.toString('utf8')
    if (buffer.length > 1024 * 1024) {
      buffer = ''
      child?.kill('SIGTERM')
      return
    }
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (!line.trim()) continue
      try { settle(JSON.parse(line)) } catch { /* ignore malformed host output */ }
    }
  }

  function ensureStarted() {
    if (child && !closed) return
    closed = false
    child = spawnImpl(command, args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    child.stdout.on('data', onData)
    child.stderr.on('data', chunk => {
      stderr = (stderr + chunk.toString('utf8')).slice(-8000)
    })
    child.once('exit', (code, signal) => {
      closed = true
      const error = new Error(`Native webview host exited (${code ?? signal ?? 'unknown'}). ${stderr}`.trim())
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(error)
      }
      pending.clear()
      readyReject?.(error)
      readyResolve = null
      readyReject = null
      closeHandler?.({ code, signal })
    })
    child.once('error', error => {
      closed = true
      readyReject?.(error)
      readyResolve = null
      readyReject = null
    })
  }

  function send(method, params = {}) {
    ensureStarted()
    if (closed || !child?.stdin?.writable) {
      return Promise.reject(new Error('Native webview host is not running.'))
    }
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`Native webview host timed out during ${method}.`))
      }, readyTimeoutMs)
      pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  return {
    kind,
    async create(options = {}) {
      ensureStarted()
      if (!ready) {
        await new Promise((resolve, reject) => {
          readyResolve = resolve
          readyReject = reject
          setTimeout(() => {
            if (!ready) {
              readyResolve = null
              readyReject = null
              child?.kill?.('SIGTERM')
              reject(new Error('Native webview host did not become ready.'))
            }
          }, readyTimeoutMs).unref?.()
        })
      }
      try { return await send('create', options) } catch (error) {
        child?.kill?.('SIGTERM')
        throw error
      }
    },
    async load(view, url) {
      if (!url || typeof url !== 'string') throw new Error('A webview URL is required.')
      return send('load', { view, url })
    },
    async show(view) { return send('show', { view }) },
    async hide(view) { return send('hide', { view }) },
    async close(view) {
      try { return await send('close', { view }) } finally {
        child?.kill?.('SIGTERM')
      }
    },
    onClose(view, handler) {
      closeHandler = typeof handler === 'function' ? handler : null
    },
    async dispose() {
      closed = true
      child?.kill?.('SIGTERM')
      child = null
    },
    get diagnostics() {
      return { pid: child?.pid || null, ready, closed, stderr }
    },
    newId: randomUUID,
  }
}
