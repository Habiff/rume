import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { validatePreviewActivation } from '../src/update-paths.mjs'

// Mirrors a Windows 8.3 temp/profile root that exists, and a freshly extracted
// target that does not exist until the installer finishes.
const shortRoot = 'C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\RumeQA-1234\\Programs\\RumePreview'
const longRoot = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\RumeQA-1234\\Programs\\RumePreview'
const oldLong = `${longRoot}\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`
const nextShort = `${shortRoot}\\1234567890abcdef1234567890abcdef`
const nextLong = `${longRoot}\\1234567890abcdef1234567890abcdef`
const realpath = value => {
  const table = {
    [shortRoot]: longRoot,
    [oldLong]: oldLong,
    [`${shortRoot}\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`]: oldLong,
  }
  if (table[value]) return table[value]
  throw new Error(`not extracted yet: ${value}`)
}

test('new target under an 8.3 parent is accepted before it exists', () => {
  assert.equal(validatePreviewActivation({
    next: nextShort, oldDir: oldLong, channelRoot: shortRoot,
    platform: 'win32', realpath,
  }), nextShort)
})

test('existing target junction escaping the preview root remains rejected', () => {
  const escaped = 'D:\\elsewhere\\1234567890abcdef1234567890abcdef'
  const real = value => {
    if (value === shortRoot) return longRoot
    if (value === oldLong) return oldLong
    if (value === nextLong || value === nextShort) return escaped
    if (value === 'D:\\elsewhere') return 'D:\\elsewhere'
    throw new Error(`unexpected ${value}`)
  }
  assert.throws(() => validatePreviewActivation({
    next: nextLong, oldDir: oldLong, channelRoot: shortRoot,
    platform: 'win32', realpath: real,
  }), /Invalid preview activation/)
})

test('target still must be a direct child of the preview root', () => {
  const nested = `${shortRoot}\\child\\1234567890abcdef1234567890abcdef`
  const real = value => {
    if (value === shortRoot) return longRoot
    if (value === oldLong) return oldLong
    if (value === `${shortRoot}\\child`) return `${longRoot}\\child`
    throw new Error(`unexpected ${value}`)
  }
  assert.throws(() => validatePreviewActivation({
    next: nested, oldDir: oldLong, channelRoot: shortRoot,
    platform: 'win32', realpath: real,
  }), /Invalid preview activation/)
})
