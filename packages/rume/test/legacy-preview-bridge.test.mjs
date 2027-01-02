import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { canonicalizePreviewPointer } from '../../../scripts/packaging/windows/preview-pointer.mjs'

const legacy = await import('../../../scripts/packaging/windows/test-fixtures/previous-0.4.0/app/src/update.mjs')

function fixture(t, fromName) {
  const home = mkdtempSync(join(tmpdir(), 'rume-legacy-bridge-'))
  const root = join(home, 'Programs', 'RumePreview')
  mkdirSync(root, { recursive: true })
  const old = join(root, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  const next = join(root, '1234567890abcdef1234567890abcdef')
  const bin = d => join(d, 'app', 'bin', 'habiff-rume.mjs')
  mkdirSync(dirname(bin(old)), { recursive: true })
  writeFileSync(bin(old), '#!/usr/bin/env node\n')
  writeFileSync(join(root, 'current.txt'), old)
  const starts = []
  const run = (source, args) => {
    // Model the real install/restore pointer and previous.txt bridge without
    // invoking a Windows executable on Linux.
    if (args[0] === '--restore-preview') {
      const [, restoreTo, restoreFrom] = args
      assert.equal(restoreTo, next)
      assert.equal(restoreFrom, old)
      assert.equal(readFileSync(join(root, 'current.txt'), 'utf8'), next)
      assert.equal(readFileSync(join(restoreTo, 'previous.txt'), 'utf8'), old)
      writeFileSync(join(root, 'current.txt'), old)
      return { code: 0, out: '' }
    }
    mkdirSync(dirname(bin(next)), { recursive: true })
    writeFileSync(bin(next), '#!/usr/bin/env node\n')
    writeFileSync(join(next, 'previous.txt'), old)
    writeFileSync(join(root, 'current.txt'), next)
    return { code: 0, out: '' }
  }
  return {
    home, root, old, next, starts,
    args: { home, dataFile: join(home, 'rume-data.json'), current: '0.4.0', binPath: bin(old), platform: 'win32', from: join(home, fromName), deps: {
      checksum: 'a'.repeat(64), verify: async () => true,
      stop: async () => {}, start: async ({ binPath }) => starts.push(binPath),
      doctor: async () => 1, run,
    } },
  }
}

test('genuine 0.4.0 updater rejects the QA rollback filename before install', async () => {
  const f = fixture(undefined, 'Rume-Rollback-Setup.exe')
  await assert.rejects(legacy.runUpdate(f.args), /local Rume-Preview-Setup\.exe/)
  assert.deepEqual(f.starts, [])
})

test('genuine 0.4.0 updater rolls back through the repaired bridge when the QA target has the accepted filename', async () => {
  const f = fixture(undefined, 'Rume-Preview-Setup.exe')
  const result = await legacy.runUpdate(f.args)
  assert.equal(result.rolledBack, true)
  assert.equal(result.reason, 'doctor reported a failure')
  assert.equal(readFileSync(join(f.root, 'current.txt'), 'utf8'), f.old)
  assert.deepEqual(f.starts, [join(f.next, 'app', 'bin', 'habiff-rume.mjs'), join(f.old, 'app', 'bin', 'habiff-rume.mjs')])
})

test('canonicalizing the short-alias pointer lets the genuine old updater reach and complete rollback', async () => {
  const f = fixture(undefined, 'Rume-Preview-Setup.exe')
  const shortDir = join(f.root, 'SHORT~1', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  writeFileSync(join(f.root, 'current.txt'), shortDir)
  const mismatched = { ...f.args, binPath: join(f.old, 'app', 'bin', 'habiff-rume.mjs') }
  await assert.rejects(legacy.runUpdate(mismatched), /Inactive preview cannot update/)
  assert.equal(canonicalizePreviewPointer(join(f.root, 'current.txt'), { realpath: value => value === shortDir ? f.old : value }), f.old)
  const result = await legacy.runUpdate(f.args)
  assert.equal(result.rolledBack, true)
  assert.equal(readFileSync(join(f.root, 'current.txt'), 'utf8'), f.old)
  assert.deepEqual(f.starts, [join(f.next, 'app', 'bin', 'habiff-rume.mjs'), join(f.old, 'app', 'bin', 'habiff-rume.mjs')])
})
