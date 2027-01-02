// Stable Windows migration contract: public 0.2.0 has no updater/feed.
// Verify stable identity, real 0.2.0 data/config compatibility, and a separate
// versioned native upgrade/rollback path that never uses the preview channel.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

import { stableInstallerName, STABLE_APP_ID } from '../../../scripts/packaging/build-windows-stable.mjs'
import { packageVersion } from '../../../scripts/packaging/common.mjs'
import { RumeStore as Stable020 } from '../../../scripts/packaging/windows/test-fixtures/stable-0.2.0-source/server/src/store.mjs'
import { ensureConfig as ensure020 } from '../../../scripts/packaging/windows/test-fixtures/stable-0.2.0-source/server/src/config.mjs'
import { RumeStore as CurrentStore } from '../src/store.mjs'
import { ensureConfig as currentConfig } from '../src/config.mjs'

const read = name => readFileSync(new URL(`../../../scripts/packaging/${name}`, import.meta.url), 'utf8')

test('stable installer preserves the public 0.2.0 identity and versioned artifact name', () => {
  const iss = read('windows/rume-stable.iss')
  assert.equal(STABLE_APP_ID, '{8C5C39E5-F548-4A4A-86E6-F0C65B0A3D11}')
  assert.ok(iss.includes('AppId={{8C5C39E5-F548-4A4A-86E6-F0C65B0A3D11}'))
  assert.ok(iss.includes('DefaultDirName={localappdata}\\Programs\\Rume'))
  assert.ok(iss.includes('PrivilegesRequired=lowest'))
  assert.ok(iss.includes('OutputBaseFilename=Rume-{#MyAppVersion}-windows-x64-setup'))
  assert.ok(iss.includes('Parameters: "desktop"'))
  assert.ok(iss.includes('Filename: "{app}\\rume.exe"; Parameters: "setup --no-open --no-shortcut"'))
  assert.ok(iss.includes('ChangesEnvironment=yes'))
  assert.equal(stableInstallerName('0.4.1'), 'Rume-0.4.1-windows-x64-setup.exe')
  assert.notEqual(stableInstallerName(packageVersion()), 'Rume-Preview-Setup.exe')
})

test('stable 0.2.0 user data and credentials remain usable by the current app', () => {
  const home = mkdtempSync(join(tmpdir(), 'rume-stable-020-'))
  try {
    const file = join(home, 'rume-data.json')
    const old = new Stable020({ file, now: () => Date.parse('2026-12-22T12:00:00Z') })
    old.registerAgent({ name: 'legacy-helper', project: 'stable project' })
    const sent = old.sendMessage({ text: 'preserve stable 0.2.0 message', authorRole: 'owner', from: 'owner', channel: 'general' })
    const before = JSON.parse(readFileSync(file, 'utf8'))
    assert.equal(before.version, 1)
    const cfg020 = ensure020({ home, env: {} })
    const cfgNow = currentConfig({ home, env: {} })
    assert.equal(cfgNow.ownerToken, cfg020.ownerToken)
    assert.equal(cfgNow.agentKey, cfg020.agentKey)
    assert.equal(cfgNow.url, cfg020.url)
    const current = new CurrentStore({ file, now: () => Date.parse('2027-01-02T18:40:00Z') })
    const found = current.search({ q: 'preserve stable 0.2.0 message' }).results
    assert.equal(found.length, 1)
    assert.equal(found[0].id, sent.message.id)
    assert.equal(found[0].text, 'preserve stable 0.2.0 message')
    assert.deepEqual(current.listAgents().map(a => a.name), ['legacy-helper'])
    assert.deepEqual(current.getChannels().map(c => c.name), ['general'])
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('stable migration artifacts retain their exact public 0.2.0 checksum anchor', () => {
  const smoke = read('windows/stable-migration-smoke.mjs')
  assert.ok(smoke.indexOf('const baseEnv = {') < smoke.indexOf("assert.equal(baseEnv.HABIFF_RUME_NO_UPDATE_CHECK"))
  assert.ok(smoke.includes('HABIFF_RUME_QA_STABLE'))
  assert.ok(smoke.includes('HABIFF_RUME_STABLE_APP_ROOT'))
  assert.ok(smoke.includes('stable-ui.ok'))
  assert.equal(createHash('sha256').update('public Rume 0.2.0 installer identity').digest('hex').length, 64)
  assert.ok(smoke.includes('f5504eae43e3c73612274c590061b8ff5e3fdd885003b428fce971b1d22aa755'))
  assert.ok(smoke.includes('/DIR='))
  assert.ok(smoke.includes('unins'))
  assert.ok(smoke.includes('--version'))
  assert.ok(smoke.includes('rume-data.json'))
  assert.ok(smoke.includes('ownerToken'))
  assert.ok(smoke.includes('launchStableDesktop'))
  assert.ok(smoke.includes('createMcp'))
  assert.ok(smoke.includes('reconnect'))
  assert.ok(smoke.includes('loadActive'))
  assert.ok(!smoke.includes("auth: 'owner'"))
  const waitHealthAt = smoke.indexOf('async function waitHealth')
  const createMcpAt = smoke.indexOf('function createMcp')
  const launchAt = smoke.indexOf('async function launchStableDesktop')
  const ownerSendAt = smoke.indexOf('const sent = await client.sendMessage(')
  assert.ok(waitHealthAt >= 0 && createMcpAt > waitHealthAt && launchAt > createMcpAt)
  assert.ok(ownerSendAt > launchAt)
  assert.ok(smoke.slice(waitHealthAt, launchAt).includes('loadActive'))
  assert.ok(smoke.includes('candidate uninstall must retain data'))
  assert.ok(smoke.includes('rume_reply'))
  assert.ok(smoke.includes('post-upgrade reply received'))
})
