import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalPathIdentity, samePathIdentity, validatePreviewActivation } from '../src/update-paths.mjs'

const root = 'C:\\Users\\QA\\AppData\\Local\\Temp\\RumeQA-1234\\Programs\\RumePreview'
const short = 'C:\\Users\\QA\\AppData\\Local\\Temp\\RUMEQU~1\\PROGRA~1\\RUMEPR~1'
const canonical = {
  [root]: root,
  [`${root}\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`]: `${root}\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
  [`${root}\\1234567890abcdef1234567890abcdef`]: `${root}\\1234567890abcdef1234567890abcdef`,
  [short]: root,
  [`${short}\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`]: `${root}\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`,
  [`${short}\\1234567890abcdef1234567890abcdef`]: `${root}\\1234567890abcdef1234567890abcdef`,
}
const windowsRealpath = value => {
  const result = canonical[value]
  if (!result) throw new Error(`unexpected path: ${value}`)
  return result
}

test('Windows canonical identity accepts short and long aliases but rejects different directories', () => {
  const oldDir = `${short}\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`
  const next = `${root}\\1234567890abcdef1234567890abcdef`
  assert.equal(validatePreviewActivation({ next, oldDir, channelRoot: root, platform: 'win32', realpath: windowsRealpath }), next)
  assert.equal(samePathIdentity(next, next, { platform: 'win32', realpath: windowsRealpath }), true)
  assert.equal(samePathIdentity(oldDir, next, { platform: 'win32', realpath: windowsRealpath }), false)
  assert.throws(() => validatePreviewActivation({ next, oldDir, channelRoot: `${root}\\elsewhere`, platform: 'win32', realpath: windowsRealpath }), /Invalid preview activation/)
  assert.throws(() => validatePreviewActivation({ next: `${root}\\child\\1234567890abcdef1234567890abcdef`, oldDir, channelRoot: root, platform: 'win32', realpath: windowsRealpath }), /Invalid preview activation/)
})

test('POSIX identity remains exact except for existing symlinks', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rume-paths-'))
  try {
    const actual = join(dir, 'actual')
    const alias = join(dir, 'alias')
    mkdirSync(join(actual, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), { recursive: true })
    mkdirSync(join(actual, '1234567890abcdef1234567890abcdef'))
    symlinkSync(actual, alias, 'dir')
    const next = join(alias, '1234567890abcdef1234567890abcdef')
    assert.equal(validatePreviewActivation({ next, oldDir: join(actual, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), channelRoot: actual }), next)
    assert.throws(() => validatePreviewActivation({ next: join(actual, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), oldDir: join(actual, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), channelRoot: actual }), /Invalid preview activation/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
