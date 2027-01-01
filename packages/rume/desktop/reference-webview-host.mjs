#!/usr/bin/env node
// Reference native-host protocol for tests and platform launchers.
// Real platform launchers replace this with a WebKitGTK/WebView2/WKWebView
// process that emits {"event":"ready"} and handles create/load/show/hide/close.
import readline from 'node:readline'

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)
const state = { loaded: [], visible: false, title: 'Rume' }

send({ event: 'ready', pid: process.pid })
rl.on('line', line => {
  let message
  try { message = JSON.parse(line) } catch { return }
  const { id, method, params = {} } = message
  try {
    if (method === 'create') {
      state.title = params.title || state.title
      send({ id, result: { view: 'reference-view', title: state.title } })
    } else if (method === 'load') {
      state.loaded.push(params.url)
      send({ id, result: { ok: true, url: params.url } })
    } else if (method === 'show') {
      state.visible = true
      send({ id, result: { visible: true } })
    } else if (method === 'hide') {
      state.visible = false
      send({ id, result: { visible: false } })
    } else if (method === 'close') {
      state.visible = false
      send({ id, result: { closed: true } })
      send({ event: 'closed', state })
      setTimeout(() => process.exit(0), 10).unref()
    } else {
      send({ id, error: { message: `Unknown method: ${method}` } })
    }
  } catch (error) {
    send({ id, error: { message: error?.message || String(error) } })
  }
})
