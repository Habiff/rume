// Synthetic QA fixture marker — do not ship.
// Test-only Agent Mail MCP endpoint. This file is launched by native-smoke.mjs
// from the QA directory and is never staged into the customer application.
import { createServer } from 'node:http'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const qa = process.env.HABIFF_RUME_QA || ''
if (!qa) throw new Error('Synthetic fixture requires HABIFF_RUME_QA')
const token = readFileSync(join(qa, 'agent-mail-token'), 'utf8').trim()
const seen = []

function reply(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers })
  res.end(body === undefined ? undefined : JSON.stringify(body))
}

function error(res, id, code, message) {
  reply(res, 200, { jsonrpc: '2.0', id, error: { code, message } })
}

const server = createServer((req, res) => {
  if (req.method !== 'POST' || req.url !== '/mcp/') return reply(res, 404, { error: 'not-found' })
  if (req.headers.authorization !== `Bearer ${token}`) return reply(res, 401, { error: 'unauthorized' })
  let text = ''
  req.setEncoding('utf8')
  req.on('data', chunk => {
    text += chunk
    if (text.length > 65536) req.destroy()
  })
  req.on('end', () => {
    let message
    try { message = JSON.parse(text) } catch { return reply(res, 400, { error: 'invalid-json' }) }
    if (message.method === 'notifications/initialized') return reply(res, 202)
    if (message.method === 'initialize') {
      return reply(res, 200, { jsonrpc: '2.0', id: message.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } }, { 'mcp-session-id': 'synthetic-session' })
    }
    if (message.method === 'tools/list') {
      return reply(res, 200, { jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'fetch_inbox' }] } })
    }
    if (message.method === 'tools/call') {
      if (message.params?.name !== 'fetch_inbox') return error(res, message.id, -32601, 'only fetch_inbox is available')
      const args = message.params.arguments || {}
      if (
        args.project_key !== '/opt/agent-mail/habiff-fleet' ||
        args.agent_name !== 'rakazo-rume' ||
        args.include_bodies !== false ||
        args.limit !== 1 ||
        args.mark_read !== false
      ) return error(res, message.id, -32003, 'read-only argument mismatch')
      seen.push('fetch_inbox')
      if (qa) {
        writeFileSync(join(qa, 'agent-mail-receipt.json'), JSON.stringify({
          calls: seen.length,
          tool: 'fetch_inbox',
          agent: args.agent_name,
          includeBodies: false,
          markRead: false,
        }))
      }
      const payload = { messages: [{ id: 1, subject: 'synthetic subject', body: 'synthetic body' }], unread_count: 1 }
      return reply(res, 200, { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: JSON.stringify(payload) }] } })
    }
    return error(res, message.id, -32601, 'unsupported method')
  })
})

server.listen(0, '127.0.0.1', () => {
  const address = server.address()
  console.log(JSON.stringify({ url: `http://127.0.0.1:${address.port}/mcp/` }))
})
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)))
}
