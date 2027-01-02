import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..', '..', '..')
const read = (path) => readFileSync(join(root, path), 'utf8')

test('Windows shortcuts and launchers open the native desktop room', () => {
  const iss = read('scripts/packaging/windows/rume.iss')
  const launcher = read('scripts/packaging/windows/launcher.go')
  const cmd = read('scripts/packaging/windows/rume.cmd')
  assert.equal(iss.includes('Parameters: "open"'), false)
  assert.equal(iss.includes('Parameters: "desktop"'), true)
  assert.match(iss, /WebView2 is required and is not skipped/)
  assert.match(iss, /not removed during uninstall/)
  assert.match(launcher, /args = \[\]string\{"desktop"\}/)
  assert.equal(launcher.includes('"open"'), false)
  assert.match(cmd, /habiff-rume\.mjs" desktop/)
  assert.equal(cmd.includes('open'), false)
})
