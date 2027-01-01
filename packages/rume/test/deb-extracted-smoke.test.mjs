import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installedLauncher } from '../../../scripts/packaging/deb-extracted-smoke.mjs'

test('extracted launcher is resolved from the package root, not a shipped test directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'rume-deb-layout-'))
  try {
    mkdirSync(join(root, 'usr', 'bin'), { recursive: true })
    mkdirSync(join(root, 'usr', 'lib', 'habiff-rume'), { recursive: true })
    writeFileSync(join(root, 'usr', 'bin', 'habiff-rume'), '#!/bin/sh\n')
    writeFileSync(join(root, 'usr', 'lib', 'habiff-rume', 'rume'), '#!/bin/sh\n')
    const found = installedLauncher(root)
    assert.equal(found.bin, join(root, 'usr', 'bin', 'habiff-rume'))
    mkdirSync(join(root, 'usr', 'lib', 'habiff-rume', 'app', 'test'), { recursive: true })
    assert.throws(() => installedLauncher(root), /must not ship dev tests/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
