// Runner5-only native migration proof: public stable 0.2.0 -> current stable
// 0.4.x -> public 0.2.0 rollback. Uses isolated user/profile directories and
// synthetic chat only. No release feed or private preview updater is involved.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { DIST, ROOT, packageVersion } from '../common.mjs'
import { qaCommand, redactQaText } from './qa-command.mjs'
import { waitForProcessExit } from './process-exit.mjs'

const PUBLIC_020 = {
  url: 'https://github.com/Habiff/rume/releases/download/v0.2.0/Rume-0.2.0-windows-x64-setup.exe',
  name: 'Rume-0.2.0-windows-x64-setup.exe',
  bytes: 24121054,
  sha256: 'f5504eae43e3c73612274c590061b8ff5e3fdd885003b428fce971b1d22aa755',
}

const work = process.env.RUME_STABLE_QA_ROOT
  ? process.env.RUME_STABLE_QA_ROOT
  : mkdtempSync(join(tmpdir(), 'RumeStableMigration-'))
mkdirSync(work, { recursive: true })
const qa = join(work, 'qa')
const userHome = join(work, 'UserProfile')
const stableRoot = join(userHome, 'AppData', 'Local', 'Programs', 'Rume')
const home = join(userHome, '.habiff-rume')
assert.ok(home.startsWith(work), 'isolated profile must live under the QA work root')
assert.notEqual(home, join(process.env.USERPROFILE || '', '.habiff-rume'))
const evidence = join(work, 'evidence')
for (const dir of [qa, userHome, home, evidence]) mkdirSync(dir, { recursive: true })
const cache = join(qa, PUBLIC_020.name)
const currentInstaller = join(DIST, 'stable-windows', `Rume-${packageVersion()}-windows-x64-setup.exe`)
assert.ok(existsSync(currentInstaller), `missing current stable installer: ${currentInstaller}`)
const expectedTree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: ROOT, encoding: 'utf8' }).trim()
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const buildReceipt = readJson(join(DIST, 'stable-windows', 'build-receipt.json'))
assert.equal(buildReceipt.commit, process.env.EXPECTED_COMMIT, 'stable installer source commit differs from checkout')
assert.equal(buildReceipt.tree, expectedTree, 'stable installer source tree differs from checkout')
assert.equal(buildReceipt.version, packageVersion())
assert.equal(buildReceipt.bytes, readFileSync(currentInstaller).length)
assert.equal(buildReceipt.sha256, createHash('sha256').update(readFileSync(currentInstaller)).digest('hex'))
const writeEvidence = (name, value) => writeFileSync(join(evidence, name), typeof value === 'string' ? value : JSON.stringify(value, null, 2))
const hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
const config = () => readJson(join(home, 'config.json'))
const currentSecrets = () => [config().ownerToken, config().agentKey, ...Object.values(config().agentKeys || {})]
const baseEnv = {
  ...process.env,
  USERPROFILE: userHome,
  HOME: userHome,
  HABIFF_RUME_HOME: home,
  HABIFF_RUME_HOST: '127.0.0.1',
  HABIFF_RUME_NO_UPDATE_CHECK: '1',
  HABIFF_RUME_STABLE_QA_PARENT: dirname(work),
  CI: 'true',
  NO_COLOR: '1',
  // Force the explicit QA webview host for this isolated user profile.
  HABIFF_RUME_WEBVIEW_HOST: join(stableRoot, 'app', 'desktop', 'native', 'rume-webview2-host.exe'),
}
assert.equal(baseEnv.HABIFF_RUME_NO_UPDATE_CHECK, '1', 'public update checks must stay disabled')
let serverRunning = false
let client
let bridge = null
let stableUiChild = null

async function run(file, args, options = {}) {
  return qaCommand(file, args, {
    cwd: work,
    env: baseEnv,
    secrets: () => (existsSync(join(home, 'config.json')) ? currentSecrets() : []),
    ...options,
  })
}
async function exec(file, args, options = {}) {
  return run(file, args, { timeout: 120000, ...options })
}
async function loadActive(name) {
  // Load the client/store from the version that is actually installed.
  const url = pathToFileURL(join(stableRoot, 'app', 'src', `${name}.mjs`))
  url.searchParams.set('migration', `${Date.now()}-${Math.random()}`)
  return import(url.href)
}
async function installedVersion() {
  const fromManifest = readJson(join(stableRoot, 'app', 'package.json')).version
  const result = await run(join(stableRoot, 'runtime', 'node.exe'), [join(stableRoot, 'app', 'bin', 'habiff-rume.mjs'), '--version'], { timeout: 30000 })
  assert.equal(result.stdout.trim(), fromManifest)
  return fromManifest
}
async function waitHealth(expectedVersion) {
  const { RumeClient } = await loadActive('client')
  const cfg = config()
  client = new RumeClient({ url: cfg.url, ownerToken: cfg.ownerToken, agentKey: cfg.agentKey })
  let last
  for (let i = 0; i < 200; i++) {
    try {
      const health = await client.health()
      if (health.ok) {
        if (expectedVersion) assert.equal(health.version, expectedVersion)
        return health
      }
    } catch (error) { last = error }
    await delay(100)
  }
  throw new Error(`installed server did not become healthy: ${last?.message || 'no response'}`)
}
function serverPid() {
  try {
    const pid = Number(readFileSync(join(home, 'rume.pid'), 'utf8').trim())
    return Number.isInteger(pid) && pid > 0 ? pid : null
  } catch {
    return null
  }
}
async function runningPid() {
  try {
    const cfg = config()
    const health = await (await fetch(`${cfg.url}/api/health`, { signal: AbortSignal.timeout(2000) })).json()
    return health?.ok && Number.isInteger(health.pid) && health.pid > 0 ? health.pid : null
  } catch {
    return null
  }
}
async function waitForPidExit(pid, label) {
  if (!pid) return
  assert.equal(await waitForProcessExit(pid), true, `${label} process ${pid} did not exit`)
}
async function start() {
  assert.equal(serverRunning, false)
  const already = await runningPid()
  assert.equal(already, null, `refusing to start over live server pid ${already}`)
  await exec(join(stableRoot, 'runtime', 'node.exe'), [join(stableRoot, 'app', 'bin', 'habiff-rume.mjs'), 'start', '--json', '--no-open'])
  serverRunning = true
  await waitHealth()
  assert.ok(serverPid(), 'running server must publish its pid before health')
}
async function stop() {
  const node = join(stableRoot, 'runtime', 'node.exe')
  const cli = join(stableRoot, 'app', 'bin', 'habiff-rume.mjs')
  // Capture the live process first. The old 0.2.0 CLI can report the HTTP
  // listener gone before its process has fully exited; the pid file remains
  // until exit and is the exact process to wait on.
  const healthPid = await runningPid()
  const pid = healthPid || (serverRunning ? serverPid() : null)
  if (existsSync(node) && existsSync(cli)) {
    await exec(node, [cli, 'stop', '--json']).catch(() => {})
  }
  await waitForPidExit(pid, 'stopped server')
  serverRunning = false
}
async function install(installer, args = []) {
  await stop()
  await exec(installer, ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', `/DIR=${stableRoot}`, ...args])
}
async function uninstall() {
  await stop()
  const uninstaller = readdirSync(stableRoot).find(name => /^unins\d+\.exe$/i.test(name))
  assert.ok(uninstaller, `uninstaller missing in ${stableRoot}`)
  await exec(join(stableRoot, uninstaller), ['/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART'])
}
async function searchMessage(text) {
  const result = await client.search({ query: text })
  assert.equal(result.results.length, 1)
  return result.results[0]
}
function assertProfile(expected) {
  const cfg = config()
  assert.deepEqual(
    { ownerToken: cfg.ownerToken, agentKey: cfg.agentKey, url: cfg.url, port: cfg.port },
    expected,
  )
  const data = readJson(join(home, 'rume-data.json'))
  assert.equal(data.version, 1)
  return data
}
function createMcp({ name, agentKey }) {
  const child = spawn(join(stableRoot, 'runtime', 'node.exe'), [join(stableRoot, 'app', 'bin', 'habiff-rume.mjs'), 'mcp', '--name', name, '--url', config().url, '--key', agentKey], {
    cwd: work,
    env: { ...baseEnv, HABIFF_RUME_HOME: home },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk })
  let buffer = ''
  let nextId = 1
  const pending = new Map()
  child.stdout.on('data', chunk => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      if (message.id && pending.has(message.id)) {
        const { resolve, timer } = pending.get(message.id)
        clearTimeout(timer)
        pending.delete(message.id)
        resolve(message)
      }
    }
  })
  const rpc = (method, params, timeoutMs = 10000) => {
    const id = nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP ${method} timed out: ${stderr}`)) }, timeoutMs)
      pending.set(id, { resolve, timer })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    })
  }
  return {
    async initialize() {
      const result = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stable-migration-smoke', version: '1.0.0' } })
      assert.equal(result.error, undefined, JSON.stringify(result.error))
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n')
      return result.result
    },
    async call(tool, args) {
      const result = await rpc('tools/call', { name: tool, arguments: args })
      assert.equal(result.error, undefined, JSON.stringify(result.error))
      assert.notEqual(result.result?.isError, true, JSON.stringify(result.result))
      const text = result.result.content[0].text
      return { text, data: JSON.parse(text) }
    },
    async close() {
      child.stdin.end()
      await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(5000)])
      if (child.exitCode === null) child.kill('SIGKILL')
    },
    stderr: () => stderr,
  }
}
async function launchStableDesktop() {
  // Real WebView2 host, only under the isolated stable migration boundary.
  writeFileSync(join(work, '.rume-qa-stable'), 'synthetic')
  const env = {
    ...baseEnv,
    HABIFF_RUME_QA_STABLE: '1',
    HABIFF_RUME_STABLE_APP_ROOT: stableRoot,
    HABIFF_RUME_STABLE_QA_PARENT: dirname(work),
    HABIFF_RUME_NO_UPDATE_CHECK: '1',
  }
  stableUiChild = spawn(join(stableRoot, 'rume.exe'), ['desktop', '--json'], {
    cwd: work,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  stableUiChild.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-32768) })
  stableUiChild.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-32768) })
  try {
    for (let i = 0; i < 300; i++) {
      if (existsSync(join(work, 'stable-ui.ok'))) break
      if (stableUiChild.exitCode !== null) throw new Error(`stable desktop exited early: ${redactQaText(stderr, currentSecrets())}`)
      await delay(100)
    }
    assert.equal(readFileSync(join(work, 'stable-ui.ok'), 'utf8'), 'visible')
    assert.equal(stderr.includes('WebView2:'), false, redactQaText(stderr, currentSecrets()))
    assert.equal(stableUiChild.exitCode === null || stableUiChild.exitCode === 0, true, redactQaText(stderr, currentSecrets()))
    assert.equal(stderr.includes('Rume desktop could not start'), false, stderr)
  } finally {
    await Promise.race([
      new Promise(resolve => stableUiChild.once('exit', resolve)),
      delay(10000),
    ])
    if (stableUiChild.exitCode === null) stableUiChild.kill('SIGKILL')
    stableUiChild = null
  }
}

try {
  // Download the exact public stable artifact and verify the public checksum
  // before any installation or mutation.
  const response = await fetch(PUBLIC_020.url, { redirect: 'follow', signal: AbortSignal.timeout(120000) })
  assert.equal(response.status, 200)
  const bytes = Buffer.from(await response.arrayBuffer())
  assert.equal(bytes.length, PUBLIC_020.bytes)
  writeFileSync(cache, bytes)
  assert.equal(hash(cache), PUBLIC_020.sha256)
  const publicSums = await (await fetch('https://github.com/Habiff/rume/releases/download/v0.2.0/SHA256SUMS')).text()
  assert.ok(publicSums.includes(`${PUBLIC_020.sha256}  ${PUBLIC_020.name}`))
  writeEvidence('public-0.2.0-download.json', { bytes: bytes.length, sha256: PUBLIC_020.sha256, source: PUBLIC_020.url })

  // Real public 0.2.0 stable installation into its actual per-user location.
  await install(cache)
  assert.equal(await installedVersion(), '0.2.0')
  assert.ok(existsSync(join(stableRoot, 'runtime', 'node.exe')))
  assert.ok(existsSync(join(stableRoot, 'app', 'bin', 'habiff-rume.mjs')))
  assert.ok(existsSync(join(stableRoot, 'rume.exe')))
  const oldPkg = readJson(join(stableRoot, 'app', 'package.json'))
  assert.equal(oldPkg.version, '0.2.0')

  // Seed genuine 0.2.0 data/config through the actual 0.2.0 installed CLI.
  await exec(join(stableRoot, 'runtime', 'node.exe'), [join(stableRoot, 'app', 'bin', 'habiff-rume.mjs'), 'setup', '--no-open', '--no-shortcut', '--json'])
  const cfg020 = config()
  await start()
  assert.equal((await client.health()).version, '0.2.0')
  const oldBridge = createMcp({ name: 'legacy-helper', agentKey: cfg020.agentKey })
  bridge = oldBridge
  await oldBridge.initialize()
  await oldBridge.call('rume_inbox', { wait_seconds: 0, limit: 1 }) // register this actual agent before delivery
  await exec(join(stableRoot, 'runtime', 'node.exe'), [join(stableRoot, 'app', 'bin', 'habiff-rume.mjs'), 'send', '@legacy-helper preserve this stable message', '--to', 'legacy-helper', '--channel', 'general', '--json'])
  const oldInbox = await oldBridge.call('rume_inbox', { wait_seconds: 0, limit: 10 })
  assert.equal(oldInbox.data.count, 1)
  const before = await searchMessage('preserve this stable message')
  assert.equal(oldInbox.data.messages[0].id, before.id)
  await oldBridge.close()
  bridge = null
  const oldData = assertProfile({ ownerToken: cfg020.ownerToken, agentKey: cfg020.agentKey, url: cfg020.url, port: cfg020.port })
  const oldAgent = oldData.agents['legacy-helper']
  assert.ok(oldAgent)
  const profileBefore = { url: cfg020.url, port: cfg020.port, messageId: before.id, messageText: before.text, agent: oldAgent.name }
  writeEvidence('before-upgrade.json', profileBefore)
  await stop()

  // Real versioned stable upgrade over the existing installed profile.
  await install(currentInstaller)
  assert.equal(await installedVersion(), packageVersion())
  const launcherVersion = await exec(join(stableRoot, 'rume.exe'), ['--version'], { env: baseEnv })
  assert.equal(launcherVersion.stdout.trim(), packageVersion())
  const cliVersion = await exec(join(stableRoot, 'bin', 'habiff-rume.exe'), ['--version'], { env: baseEnv })
  assert.equal(cliVersion.stdout.trim(), packageVersion())
  assert.ok(existsSync(join(stableRoot, 'app', 'desktop', 'native', 'rume-webview2-host.exe')), 'WebView2 host must be staged')
  assert.ok(!existsSync(join(stableRoot, 'app', 'scripts')), 'QA scripts must not be installed')
  assert.ok(!existsSync(join(stableRoot, 'app', 'test-fixtures')), 'QA fixtures must not be installed')
  const currentPkg = readJson(join(stableRoot, 'app', 'package.json'))
  assert.equal(currentPkg.version, packageVersion())
  const build = readJson(join(stableRoot, 'app', 'build.json'))
  assert.equal(build.commit, process.env.EXPECTED_COMMIT)
  assert.equal(build.tree, expectedTree)
  assert.equal(build.version, packageVersion())
  assert.equal(build.dirty, false)
  assert.equal(build.versionMatches, true)
  const cfgNow = config()
  assert.deepEqual(
    { ownerToken: cfgNow.ownerToken, agentKey: cfgNow.agentKey, url: cfgNow.url, port: cfgNow.port },
    { ownerToken: cfg020.ownerToken, agentKey: cfg020.agentKey, url: cfg020.url, port: cfg020.port },
  )
  await start()
  const after = await searchMessage('preserve this stable message')
  assert.equal(after.id, before.id)
  assert.equal(after.text, before.text)
  assert.equal(after.threadId, before.threadId)
  assertProfile({ ownerToken: cfg020.ownerToken, agentKey: cfg020.agentKey, url: cfg020.url, port: cfg020.port })

  // Existing agent can reconnect through the new MCP and receive new work.
  bridge = createMcp({ name: 'legacy-helper', agentKey: cfgNow.agentKey })
  const init = await bridge.initialize()
  assert.equal(init.serverInfo.version, packageVersion())
  // The owner client holds both credentials; rume_send is made as the owner
  // only to inject new work, then MCP verifies the agent receives it.
  const sent = await client.sendMessage({
    text: '@legacy-helper post-upgrade reconnect check', to: ['legacy-helper'], channel: 'general', authorRole: 'owner', from: 'owner',
  })
  const inbox = await bridge.call('rume_inbox', { wait_seconds: 0, limit: 10 })
  assert.equal(inbox.data.count, 1)
  assert.equal(inbox.data.messages[0].id, sent.message.id)
  assert.equal(inbox.data.messages[0].text, '@legacy-helper post-upgrade reconnect check')
  // rume_reply persists the agent's reply. This proof does not claim a new
  // owner notification: the response has no deliverable recipient.
  await bridge.call('rume_reply', { message_id: inbox.data.messages[0].id, text: 'post-upgrade reply received' })
  await bridge.close()
  bridge = null
  await stop()
  await start()
  const persisted = await searchMessage('post-upgrade reply received')
  assert.ok(persisted.id)
  const reconnect = createMcp({ name: 'legacy-helper', agentKey: cfgNow.agentKey })
  bridge = reconnect
  await reconnect.initialize()
  const secondInbox = await reconnect.call('rume_inbox', { wait_seconds: 0, limit: 10 })
  assert.equal(secondInbox.data.count, 0, 'already delivered work must not replay after restart')
  await reconnect.close()
  bridge = null

  // Native launch must keep working after the reconnect/restart.
  await launchStableDesktop()
  const finalData = assertProfile({ ownerToken: cfg020.ownerToken, agentKey: cfg020.agentKey, url: cfg020.url, port: cfg020.port })
  assert.ok(finalData.messages.some(m => m.text === 'post-upgrade reply received'))
  const upgradeReceipt = {
    from: '0.2.0',
    to: packageVersion(),
    stableRoot,
    oldMessageId: before.id,
    configPreserved: true,
    messagePreserved: true,
    agentReconnected: true,
    replyPersisted: true,
    noReplay: true,
    desktopLaunched: true,
    currentInstaller: { name: `Rume-${packageVersion()}-windows-x64-setup.exe`, sha256: hash(currentInstaller) },
    previousInstaller: { name: PUBLIC_020.name, sha256: PUBLIC_020.sha256 },
  }
  writeEvidence('upgrade-receipt.json', upgradeReceipt)
  await stop()

  // Roll back by removing the candidate, then reinstalling the exact public
  // 0.2.0 artifact. Uninstalling first avoids depending on Inno's in-place
  // downgrade policy; the user profile must survive both operations.
  await uninstall()
  assert.equal(existsSync(join(stableRoot, 'app')), false)
  assert.ok(existsSync(join(home, 'rume-data.json')), 'candidate uninstall must retain data')
  await install(cache)
  assert.equal(await installedVersion(), '0.2.0')
  await start()
  const rollbackMessage = await searchMessage('post-upgrade reply received')
  assert.equal(rollbackMessage.id, persisted.id)
  const rollbackData = assertProfile({ ownerToken: cfg020.ownerToken, agentKey: cfg020.agentKey, url: cfg020.url, port: cfg020.port })
  assert.ok(rollbackData.messages.some(m => m.text === '@legacy-helper preserve this stable message'))
  assert.ok(rollbackData.messages.some(m => m.text === 'post-upgrade reply received'))
  writeEvidence('rollback-receipt.json', {
    restoredVersion: '0.2.0',
    configPreserved: true,
    messagesPreserved: true,
    installer: { name: PUBLIC_020.name, sha256: PUBLIC_020.sha256 },
  })
  await stop()

  // Uninstall must not delete the retained user profile.
  await uninstall()
  assert.equal(existsSync(join(stableRoot, 'app')), false, 'application directory should be removed by uninstaller')
  assert.ok(existsSync(join(home, 'rume-data.json')), 'user data must be retained')
  writeEvidence('uninstall-receipt.json', { appFilesRemoved: true, userDataRetained: true })
  writeEvidence('summary.json', {
    status: 'PASS',
    public020: PUBLIC_020,
    currentVersion: packageVersion(),
    upgrade: upgradeReceipt,
    rollback: true,
    uninstallRetainsData: true,
  })
  console.log('PASS stable 0.2.0 -> current -> 0.2.0 -> uninstall, data and credentials preserved')
} finally {
  if (stableUiChild) stableUiChild.kill('SIGKILL')
  await stop().catch(() => {})
  if (bridge) await bridge.close().catch(() => {})
  // Keep evidence under the QA work directory for the workflow artifact.
  console.log(`Stable migration evidence: ${evidence}`)
}
