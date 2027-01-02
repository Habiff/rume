// Platform-neutral desktop lifecycle for Rume.
// This module owns a background Rume service and a platform-webview adapter.
// It never opens the user's default browser and never embeds the owner token
// in process arguments.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'

import { ensureConfig, isLoopbackHost } from './config.mjs'
import { RumeClient } from './client.mjs'

const LOOPBACK_PROTOCOLS = new Set(['http:', 'https:'])

export class DesktopShellError extends Error {
  constructor(message, code = 'desktop-shell-error') {
    super(message)
    this.name = 'DesktopShellError'
    this.code = code
  }
}

export function safeRoomUrl(url, { allowRemote = false } = {}) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    throw new DesktopShellError('The room address is invalid.', 'invalid-room-url')
  }
  if (!LOOPBACK_PROTOCOLS.has(parsed.protocol)) {
    throw new DesktopShellError('The desktop shell only loads local HTTP(S) rooms.', 'navigation-blocked')
  }
  if (!allowRemote && !isLoopbackHost(parsed.hostname)) {
    throw new DesktopShellError('The desktop shell only loads the loopback Rume room.', 'navigation-blocked')
  }
  if (parsed.username || parsed.password) {
    throw new DesktopShellError('Credentials are not allowed in the room URL.', 'navigation-blocked')
  }
  return parsed.href
}

export function redactedRoomUrl(url) {
  const parsed = new URL(safeRoomUrl(url))
  parsed.hash = parsed.hash ? '#[redacted]' : ''
  return parsed.href
}

export const DEFAULT_CAPABILITIES = Object.freeze({
  platformWebview: false,
  backgroundService: true,
  ownerRoom: true,
  deliveryReceipts: true,
  taskWake: 'supported-task-callback',
  pollingFallback: true,
  universalWake: false,
})

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitForVerifiedHealth(client, { timeoutMs, childState }) {
  const started = Date.now()
  let lastError = null
  while (Date.now() - started < timeoutMs) {
    if (childState?.exit) {
      throw new DesktopShellError(
        `The background Rume service exited before it was ready (code ${childState.exit.code ?? 'unknown'}).`,
        'service-exited',
      )
    }
    try {
      const health = await client.health()
      if (health?.ok && health.service === 'habiff-rume') {
        await client.verifyOwnerIdentity()
        return health
      }
      lastError = new Error('Another service answered on the Rume address.')
    } catch (error) {
      lastError = error
    }
    await sleep(100)
  }
  throw new DesktopShellError(
    `Rume did not become ready. ${lastError?.message || ''}`.trim(),
    'service-not-ready',
  )
}

/**
 * Create the platform-neutral lifecycle around a real Rume child service and
 * a supplied platform webview adapter.
 *
 * adapter methods:
 *   create({ title }) -> view
 *   load(view, url) -> void
 *   show(view) / hide(view) / close(view) -> void
 *   onClose(view, handler) -> void (optional)
 *
 * The shell starts a service only when an existing verified Rume service is
 * not available. It never kills a service it did not start.
 */
export function createDesktopShell({
  home,
  servePath,
  host = '127.0.0.1',
  port,
  env = process.env,
  webview,
  readinessTimeoutMs = 10000,
  onEvent = () => {},
  spawnImpl = spawn,
  clientFactory = ({ url, ownerToken }) => new RumeClient({ url, ownerToken, verifyIdentity: true }),
  platform = process.platform,
  runtimePath = process.env.HABIFF_RUME_NODE || '',
} = {}) {
  if (!home) throw new DesktopShellError('A private Rume home is required.', 'invalid-home')
  if (!servePath || !existsSync(servePath)) {
    throw new DesktopShellError('The bundled Rume server entry is missing.', 'missing-server')
  }
  if (!runtimePath || !existsSync(runtimePath)) {
    throw new DesktopShellError('The bundled Node runtime is missing.', 'missing-runtime')
  }
  if (!webview || typeof webview.create !== 'function' || typeof webview.load !== 'function') {
    throw new DesktopShellError('A platform webview adapter is required.', 'missing-webview')
  }

  let config = null
  let child = null
  let childState = null
  let view = null
  let startedHere = false
  let closing = false
  let serviceHealth = null
  let stopPromise = null
  const closeWaiters = new Set()

  const notifyClosed = () => {
    for (const resolve of closeWaiters) resolve()
    closeWaiters.clear()
  }

  const emit = (type, fields = {}) => {
    try {
      onEvent({ type, ...fields })
    } catch {
      // Observers must not break lifecycle.
    }
  }

  function ownerRoomUrl(current) {
    const base = safeRoomUrl(current.url)
    return `${base.replace(/#.*$/, '')}#${encodeURIComponent(current.ownerToken)}`
  }

  async function ensureService() {
    config = ensureConfig({ home, port, host, env })
    const candidateClient = clientFactory({ url: config.url, ownerToken: config.ownerToken })
    let health = null
    try {
      health = await candidateClient.health()
    } catch {
      // No verified service yet.
    }
    if (health?.ok && health.service === 'habiff-rume' && health.instanceId) {
      let verifiedInstance = null
      try {
        verifiedInstance = await candidateClient.verifyOwnerIdentity()
      } catch {
        verifiedInstance = null
      }
      if (!verifiedInstance || verifiedInstance !== health.instanceId) {
        throw new DesktopShellError(
          'Another Rume service owns this address, but this desktop identity cannot verify it.',
          'service-identity-mismatch',
        )
      }
      serviceHealth = health
      startedHere = false
      emit('service-reused', { url: redactedRoomUrl(config.url), instanceId: health.instanceId })
      return
    }
    if (health) {
      throw new DesktopShellError('Another service owns this Rume address.', 'service-address-occupied')
    }

    const childEnv = {
      PATH: env.PATH || '',
      HOME: env.HOME || '',
      LANG: env.LANG || 'C.UTF-8',
      HABIFF_RUME_HOME: home,
      HABIFF_RUME_PORT: String(config.port),
      HABIFF_RUME_HOST: config.host,
      HABIFF_RUME_OWNER_TOKEN: config.ownerToken,
      HABIFF_RUME_AGENT_KEY: config.agentKey,
    }
    for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE']) {
      if (env[key]) childEnv[key] = env[key]
    }
    if (env.RUME_REQUIRE_FIXTURE === '1') {
      for (const key of ['RUME_REQUIRE_FIXTURE', 'HABIFF_RUME_QA', 'HABIFF_RUME_PROFILE']) {
        if (env[key]) childEnv[key] = env[key]
      }
    }
    const pendingChildState = { exit: null, error: null }
    childState = pendingChildState
    child = spawnImpl(runtimePath, [servePath, '--port', String(config.port), '--host', config.host], {
      detached: platform !== 'win32',
      stdio: env.HABIFF_RUME_DESKTOP_DEBUG === '1'
        ? ['ignore', 'inherit', 'inherit']
        : ['ignore', 'ignore', 'ignore'],
      env: childEnv,
      windowsHide: true,
    })
    child.once('exit', (code, signal) => {
      pendingChildState.exit = { code, signal }
      if (childState === pendingChildState) emit('service-exit', { code, signal })
    })
    child.once('error', error => {
      pendingChildState.error = error
      if (childState === pendingChildState) emit('service-error', { message: error.message })
    })
    startedHere = true
    emit('service-starting', { url: redactedRoomUrl(config.url), pid: child.pid || null })
    const client = clientFactory({ url: config.url, ownerToken: config.ownerToken })
    try {
      serviceHealth = await waitForVerifiedHealth(client, {
        timeoutMs: readinessTimeoutMs,
        childState,
      })
      child.unref?.()
      emit('service-ready', {
        url: redactedRoomUrl(config.url),
        pid: child.pid || null,
        instanceId: serviceHealth.instanceId,
      })
    } catch (error) {
      if (child.pid && !childState.exit) {
        try { child.kill('SIGTERM') } catch { /* cleanup */ }
      }
      child = null
      childState = null
      startedHere = false
      throw error
    }
  }

  async function start() {
    if (closing) throw new DesktopShellError('The desktop shell is closed.', 'closed')
    if (!config) await ensureService()
    if (!view) {
      view = await webview.create({ title: 'Rume — owner room' })
      if (typeof webview.onClose === 'function') {
        webview.onClose(view, () => {
          view = null
          emit('window-closed')
          notifyClosed()
        })
      }
    }
    const roomUrl = ownerRoomUrl(config)
    await webview.load(view, safeRoomUrl(roomUrl))
    await webview.show?.(view)
    emit('room-shown', { url: redactedRoomUrl(roomUrl), instanceId: serviceHealth?.instanceId || null })
    return getState()
  }

  async function show() {
    if (!config) return start()
    if (!view) return start()
    await webview.show?.(view)
    emit('room-shown', { url: redactedRoomUrl(ownerRoomUrl(config)) })
    return getState()
  }

  async function hide() {
    if (view) await webview.hide?.(view)
    emit('room-hidden')
    return getState()
  }

  function getState() {
    return {
      service: {
        running: !!serviceHealth,
        startedHere,
        instanceId: serviceHealth?.instanceId || null,
        url: config ? redactedRoomUrl(config.url) : null,
      },
      window: { open: !!view },
      capabilities: {
        ...DEFAULT_CAPABILITIES,
        platformWebview: true,
      },
    }
  }

  function waitForClose() {
    if (!view) return Promise.resolve()
    return new Promise(resolve => closeWaiters.add(resolve))
  }

  async function stop() {
    if (stopPromise) return stopPromise
    closing = true
    stopPromise = (async () => {
      if (view) {
        try { await webview.close?.(view) } catch { /* close */ }
        view = null
      }
      const ownedChild = startedHere ? child : null
      const ownedState = startedHere ? childState : null
      try { emit('stopping', { pid: ownedChild?.pid || null }) } catch { /* observers */ }
      if (ownedChild && !ownedState?.exit) {
        try { ownedChild.kill('SIGTERM') } catch { /* cleanup */ }
        const deadline = Date.now() + 5000
        while (!ownedState?.exit && Date.now() < deadline) await sleep(25)
      }
      child = null
      childState = null
      serviceHealth = null
      config = null
      startedHere = false
      emit('stopped')
      notifyClosed()
      return getState()
    })()
    return stopPromise
  }

  return { start, show, hide, stop, getState, waitForClose }
}
