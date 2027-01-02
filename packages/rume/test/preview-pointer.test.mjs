import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonicalizePreviewPointer } from '../../../scripts/packaging/windows/preview-pointer.mjs'

test('QA bridge uses one canonical root for child cwd and pointer, and tolerates only intentional exit 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rume-pointer-'))
  const pointer = join(dir, 'current.txt')
  const target = join(dir, 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  writeFileSync(pointer, 'C:\\SHORT\\aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa')
  assert.equal(canonicalizePreviewPointer(pointer, { realpath: () => target }), target)
  assert.equal(readFileSync(pointer, 'utf8'), target)
  assert.throws(() => canonicalizePreviewPointer(pointer, { realpath: () => { throw new Error('missing') } }), /missing/)
  const smoke = readFileSync(new URL('../../../scripts/packaging/windows/update-smoke.mjs', import.meta.url), 'utf8')
  assert.match(smoke, /const work=realpathSync\.native\(mkdtempSync\(join\(tmpdir\(\),'RumeQA-'\)\)\)/)
  assert.ok(smoke.includes("expectedCurrent.sha256]))"))
  assert.ok(!smoke.includes("expectedCurrent.sha256],{allowExit1:true})"))
})
