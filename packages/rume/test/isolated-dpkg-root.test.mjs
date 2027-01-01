import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const script = join(import.meta.dirname, '..', '..', '..', 'scripts', 'packaging', 'isolated-dpkg-root.sh')

test('isolated dpkg helper refuses the host root and installs dependencies only under Dir', () => {
  const text = readFileSync(script, 'utf8')
  assert.match(text, /refusing host root/)
  assert.match(text, /Dir=\$root/)
  assert.match(text, /dpkg --root=/)
  assert.equal(text.includes('apt-get install -y'), false)
  for (const root of ['/', '/usr']) {
    const result = spawnSync('bash', [script, '/tmp/rume-not-a-deb', root], { encoding: 'utf8' })
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /refusing host root/)
  }
})
