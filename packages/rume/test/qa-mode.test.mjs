import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveQaConnector } from '../src/qa-mode.mjs'

function boundary(t, origin = 'http://127.0.0.1:18765/mcp/') {
  const root = mkdtempSync(join(tmpdir(), 'rume-qa-mode-'))
  const profile = join(root, 'RumePreview')
  const home = join(profile, 'data')
  mkdirSync(home, { recursive: true })
  writeFileSync(join(root, '.rume-qa'), 'synthetic')
  writeFileSync(join(root, 'agent-mail-origin'), origin)
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, home, profile, env: { RUME_REQUIRE_FIXTURE: '1', HABIFF_RUME_QA: root, HABIFF_RUME_HOME: home } }
}

test('QA mode requires marker, isolated home, exact loopback /mcp and explicit requirement', t => {
  const { root, home, profile, env } = boundary(t)
  assert.deepEqual(resolveQaConnector(env, { home, profile }), { syntheticOrigin: 'http://127.0.0.1:18765/mcp/' })
  assert.equal(resolveQaConnector({}, { home, profile }), null)
  assert.throws(() => resolveQaConnector({ RUME_REQUIRE_FIXTURE: '1' }, { home, profile }), /boundary/)
  assert.throws(() => resolveQaConnector({ RUME_REQUIRE_FIXTURE: '1', HABIFF_RUME_QA: root }, { home: '/outside', profile }), /isolated QA home/)
  writeFileSync(join(root, '.rume-qa'), 'wrong')
  assert.throws(() => resolveQaConnector(env, { home, profile }), /marker/)
})

test('QA mode rejects remote, credentialed, queried and non-MCP origins', t => {
  for (const origin of [
    'https://127.0.0.1:18765/mcp/',
    'http://192.168.1.5:18765/mcp/',
    'http://user:pass@127.0.0.1:18765/mcp/',
    'http://127.0.0.1:18765/other',
    'http://127.0.0.1:18765/mcp/?x=1',
  ]) {
    const { home, profile, env } = boundary(t, origin)
    assert.throws(() => resolveQaConnector(env, { home, profile }), /origin/)
  }
})
