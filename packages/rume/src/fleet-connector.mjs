// Owner-authorized remote MCP connector. Never forwards credentials on redirect.
export const AGENT_MAIL_ENDPOINT = 'http://100.74.192.5:8765/mcp/'
export const AGENT_MAIL_PROJECT = '/opt/agent-mail/habiff-fleet'

// Synthetic loopback endpoints are enabled only by a server's explicit test config.

export class FleetConnectorError extends Error {
  constructor(message, code='connector-error', status=502) {
    super(message); this.name='FleetConnectorError'; this.code=code; this.status=status
  }
}

function endpointOf(value, syntheticOrigin='') {
  const url = new URL(value)
  if (url.username || url.password || url.search || url.hash) throw new FleetConnectorError('Endpoint must not contain credentials, query, or fragment.', 'invalid-endpoint', 400)
  const allowed = value === AGENT_MAIL_ENDPOINT
  let synthetic = false
  if (syntheticOrigin) {
    const local = new URL(syntheticOrigin)
    synthetic = url.href === local.href && local.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(local.hostname) && /^\/mcp\/?$/.test(local.pathname)
  }
  if (!allowed && !synthetic) throw new FleetConnectorError('Choose the approved Agent Mail connection or the configured synthetic test service.', 'endpoint-not-allowed', 400)
  return url.href
}

function decode(message) {
  if (Array.isArray(message)) throw new FleetConnectorError('Batched MCP replies are not supported.', 'invalid-mcp')
  if (!message || message.jsonrpc !== '2.0') throw new FleetConnectorError('Malformed MCP reply.', 'invalid-mcp')
  if (message.error) {
    const code = message.error.code
    if (code === -32001 || code === -32003) throw new FleetConnectorError('The service denied this identity or permission.', 'permission-denied', 403)
    throw new FleetConnectorError(`MCP request failed (code ${String(code).slice(0,30)}).`, 'mcp-error')
  }
  if (!('result' in message)) throw new FleetConnectorError('MCP reply has no result.', 'invalid-mcp')
  return message.result
}

export async function createFleetConnector({endpoint, token, identity, agent, fetchImpl=fetch, timeoutMs=10000, signal, syntheticOrigin=''}={}) {
  const url = endpointOf(endpoint, syntheticOrigin)
  if (typeof token !== 'string' || !token || token.length > 2048) throw new FleetConnectorError('Authorization is required.', 'auth-required', 401)
  if (typeof identity !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/.test(identity)) throw new FleetConnectorError('Choose a valid explicit identity.', 'invalid-identity', 400)
  if (agent !== undefined && agent !== identity) throw new FleetConnectorError('Mailbox identity must match the selected identity.', 'identity-mismatch', 403)
  let sessionId = ''
  let calls = 0
  let requestId = 0
  const callsLimit = 3
  const request = async (method, params, notification=false) => {
    if (signal?.aborted) throw new FleetConnectorError('Connection check was cancelled.', 'cancelled', 499)
    if (!notification && calls++ > callsLimit) throw new FleetConnectorError('MCP call limit reached.', 'limit-reached', 429)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(30000, Math.max(100, timeoutMs)))
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, {once:true})
    let response
    try {
      response = await fetchImpl(url, {
        method:'POST',
        headers:{
          'content-type':'application/json', accept:'application/json, text/event-stream',
          authorization:`Bearer ${token}`,
          'user-agent':'rume-connector/1',
          ...(sessionId ? {'mcp-session-id':sessionId} : {}),
        },
        body:JSON.stringify({jsonrpc:'2.0', ...(notification ? {} : {id:'req-'+(++requestId)}), method, ...(params === undefined ? {} : {params})}),
        signal:controller.signal,
        redirect:'error',
      })
    } catch (error) {
      if (error?.name === 'AbortError') throw new FleetConnectorError(signal?.aborted ? 'Connection check was cancelled.' : 'Connection timed out.', 'timeout', 504)
      throw new FleetConnectorError('Could not reach the MCP service.', 'offline', 502)
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort)
    }
    if (notification) {
      if (response.status >= 300) throw new FleetConnectorError(`MCP notification failed with HTTP ${response.status}.`, 'protocol-error')
      return {}
    }
    if (response.status === 401) throw new FleetConnectorError('Authorization was rejected. Sign in again.', 'auth-rejected', 401)
    if (response.status === 403) throw new FleetConnectorError('This identity is not allowed to read that mailbox.', 'permission-denied', 403)
    if (response.status === 404) throw new FleetConnectorError('MCP endpoint or session was not found.', 'not-found', 404)
    if (!response.ok) throw new FleetConnectorError(`MCP service returned HTTP ${response.status}.`, 'http-error', 502)
    if (response.headers.get('mcp-session-id')) sessionId = String(response.headers.get('mcp-session-id')).slice(0, 200)
    const type = response.headers.get('content-type') || ''
    const text = await response.text()
    if (text.length > 256*1024) throw new FleetConnectorError('MCP reply was too large.', 'response-too-large')
    if (type.includes('text/event-stream')) {
      const frames = []
      for (const line of text.split(/\r?\n/)) if (line.startsWith('data:')) {
        try { frames.push(JSON.parse(line.slice(5).trim())) } catch { throw new FleetConnectorError('Malformed MCP event stream.', 'invalid-mcp') }
      }
      const message = frames.find(frame => frame.id === 'req-'+requestId)
      if (!message) throw new FleetConnectorError('MCP stream did not answer initialize.', 'invalid-mcp')
      return decode(message)
    }
    if (!type.includes('application/json')) throw new FleetConnectorError('MCP service did not return JSON or an event stream.', 'invalid-mcp')
    try { return decode(JSON.parse(text)) } catch (error) {
      if (error instanceof FleetConnectorError) throw error
      throw new FleetConnectorError('Malformed MCP JSON reply.', 'invalid-mcp')
    }
  }
  const initialize = await request('initialize', {protocolVersion:'2025-06-18', capabilities:{}, clientInfo:{name:'rume-owner-room', version:'1'}})
  if (!initialize || typeof initialize !== 'object') throw new FleetConnectorError('Invalid MCP initialize result.', 'invalid-mcp')
  if (signal?.aborted) throw new FleetConnectorError('Connection check was cancelled.', 'cancelled', 499)
  await request('notifications/initialized', undefined, true)
  const tools = await request('tools/list', {})
  const names = new Set(Array.isArray(tools?.tools) ? tools.tools.map(tool => tool?.name) : [])
  // Some deployments reject tools/list at HTTP level, handled above. Never hide a denial.
  if (!names.has('fetch_inbox')) throw new FleetConnectorError('This service does not expose the Agent Mail inbox tool.', 'tool-missing', 403)
  return {
    endpoint:url,
    identity,
    // Do not allow arbitrary remote tool calls through the owner connector.
    async checkInbox(projectKey=AGENT_MAIL_PROJECT) {
      if (typeof projectKey !== 'string' || projectKey.length > 512 || !projectKey.startsWith('/')) throw new FleetConnectorError('Invalid project key.', 'invalid-project', 400)
      const result = await request('tools/call', {name:'fetch_inbox', arguments:{project_key:projectKey, agent_name:identity, include_bodies:false, limit:1, mark_read:false}})
      if (!result || typeof result !== 'object') throw new FleetConnectorError('Invalid inbox tool result.', 'invalid-tool-result')
      if (result.isError) throw new FleetConnectorError('The service denied the read-only inbox check.', 'permission-denied', 403)
      const content = result.content
      if (!Array.isArray(content) || content.some(item => !item || typeof item.type !== 'string')) throw new FleetConnectorError('Invalid inbox content.', 'invalid-tool-result')
      const text = content.find(item => item.type === 'text')?.text
      if (typeof text !== 'string' || text.length > 128*1024) throw new FleetConnectorError('Inbox tool returned no bounded text result.', 'invalid-tool-result')
      let parsed
      try { parsed = JSON.parse(text) } catch { throw new FleetConnectorError('Inbox tool returned malformed data.', 'invalid-tool-result') }
      if (!parsed || typeof parsed !== 'object') throw new FleetConnectorError('Invalid inbox payload.', 'invalid-tool-result')
      const rows = Array.isArray(parsed) ? parsed : (parsed.messages ?? parsed.inbox ?? parsed.items ?? parsed.results)
      if (!Array.isArray(rows)) throw new FleetConnectorError('Inbox response has no messages array.', 'invalid-tool-result')
      if (rows.length > 1) throw new FleetConnectorError('Read check returned more than one message.', 'invalid-tool-result')
      return {ok:true, identity, service: url === AGENT_MAIL_ENDPOINT ? 'agent-mail' : 'synthetic', mailCount:rows.length, messageBodyRead:false, unreadCount: typeof parsed.unread_count === 'number' ? parsed.unread_count : null}
    },
    async close() {
      // Keep close minimal; the server may return 405 when sessions are unsupported.
      if (!sessionId) return
      calls = 0
      sessionId = ''
    },
    get sessionId(){return sessionId},
  }
}

