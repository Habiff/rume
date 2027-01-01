// Exercise an extracted .deb launcher. Dev tests stay in the source checkout.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function installedLauncher(root) {
  const shippedTests = join(root, 'usr', 'lib', 'habiff-rume', 'app', 'test')
  const bin = join(root, 'usr', 'bin', 'habiff-rume')
  const payload = join(root, 'usr', 'lib', 'habiff-rume', 'rume')
  assert.equal(existsSync(shippedTests), false, 'package must not ship dev tests')
  assert.ok(existsSync(bin), `missing extracted launcher ${bin}`)
  assert.ok(existsSync(payload), `missing extracted payload launcher ${payload}`)
  return { bin, payload }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} exited ${result.status}: ${result.stderr || result.stdout}`)
  }
  return result
}

async function main() {
  const deb = resolve(process.argv[2] || '')
  assert.ok(existsSync(deb), 'usage: node scripts/packaging/deb-extracted-smoke.mjs <package.deb>')
  const bytes = readFileSync(deb)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const artifactDir = resolve(process.env.RUME_ARTIFACT_DIR || 'artifacts')
  mkdirSync(artifactDir, { recursive: true })
  const artifact = join(artifactDir, 'Rume-0.4.0-linux-x64.deb')
  copyFileSync(deb, artifact)
  writeFileSync(join(artifactDir, 'SHA256SUMS'), `${sha256}  Rume-0.4.0-linux-x64.deb\n`)
  console.log(`DEBIAN_SIZE=${bytes.length}`)
  console.log(`DEBIAN_SHA256=${sha256}`)
  console.log(`ARTIFACT=${artifact}`)

  const root = mkdtempSync(join(tmpdir(), 'rume-deb-root-'))
  try {
    run('dpkg-deb', ['-x', deb, root])
    const { bin } = installedLauncher(root)
    run(bin, ['--version'], { env: { ...process.env, NO_COLOR: '1' } })
    const home = mkdtempSync(join(tmpdir(), 'rume-deb-home-'))
    run(process.execPath, ['scripts/packaging/smoke-installed.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        RUME_TEST_BIN: bin,
        RUME_TEST_HOME: home,
        RUME_TEST_PORT: process.env.RUME_TEST_PORT || '43771',
        RUME_TEST_LABEL: 'deb-extracted',
        RUME_TEST_INSTALL_KIND: 'deb',
        RUME_TEST_UPDATE_PLAN: '0',
      },
    })
    run(process.execPath, ['--test', 'packages/rume/test/desktop-lifecycle.test.mjs'], {
      cwd: process.cwd(),
      env: { ...process.env, HABIFF_RUME_BIN: bin, NO_COLOR: '1' },
    })
    console.log('EXTRACTED_LIFECYCLE_OK')
  } finally {
    rmSync(root, { recursive: true, force: true })
    assert.equal(existsSync(root), false)
    console.log('ISOLATED_UNINSTALL_OK')
  }
  assert.ok(readdirSync(artifactDir).includes('Rume-0.4.0-linux-x64.deb'))
  assert.equal(statSync(artifact).size, bytes.length)
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])
if (isMain) {
  main().catch((error) => {
    console.error(error?.stack || error)
    process.exit(1)
  })
}
