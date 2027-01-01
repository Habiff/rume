import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const script = join(import.meta.dirname, '..', '..', '..', 'scripts', 'packaging', 'isolated-dpkg-root.sh')

test('isolated apt root copies the archive key and rewrites signed-by before install', () => {
  const text = readFileSync(script, 'utf8')
  assert.match(text, /Acquire::AllowInsecureRepositories=false/)
  assert.match(text, /dependency has no candidate/)
  assert.equal(text.includes('AllowInsecureRepositories=true'), false)
  const host = mkdtempSync(join(tmpdir(), 'rume-apt-host-'))
  const root = mkdtempSync(join(tmpdir(), 'rume-apt-root-'))
  const keys = mkdtempSync(join(tmpdir(), 'rume-keys-'))
  try {
    mkdirSync(join(host, 'sources.list.d'), { recursive: true })
    writeFileSync(join(host, 'sources.list'), 'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] http://archive.ubuntu.com/ubuntu noble main\n')
    writeFileSync(join(host, 'sources.list.d', 'ubuntu.sources'), 'Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n')
    writeFileSync(join(keys, 'ubuntu-archive-keyring.gpg'), 'fixture-key')
    const prepared = spawnSync('bash', [script, '--prepare-fixture', host, root], {
      encoding: 'utf8',
      env: { ...process.env, RUME_KEYRING_DIR: keys },
    })
    assert.equal(prepared.status, 0, prepared.stderr)
    const rewritten = readFileSync(join(root, 'etc', 'apt', 'sources.list'), 'utf8')
    assert.match(rewritten, new RegExp(`signed-by=${root}/usr/share/keyrings/ubuntu-archive-keyring.gpg`))
    assert.equal(readFileSync(join(root, 'usr', 'share', 'keyrings', 'ubuntu-archive-keyring.gpg'), 'utf8'), 'fixture-key')
    assert.match(readFileSync(join(root, 'etc', 'apt', 'sources.list.d', 'ubuntu.sources'), 'utf8'), new RegExp(`Signed-By: ${root}/usr/share/keyrings/ubuntu-archive-keyring.gpg`))
  } finally {
    rmSync(host, { recursive: true, force: true })
    rmSync(root, { recursive: true, force: true })
    rmSync(keys, { recursive: true, force: true })
  }
  for (const bad of ['/', '/usr']) {
    const result = spawnSync('bash', [script, '/tmp/rume-not-a-deb', bad], { encoding: 'utf8' })
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /refusing host root/)
  }
})
