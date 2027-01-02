// Stable Windows identity build. This is intentionally separate from the
// private Rume Preview updater: public 0.2.0 has no update feed/command.
// It preserves the stable AppId, per-user install directory and user profile.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DIST, NODE_VERSION, ROOT, downloadNode, findInnoSetup, loadNodeShasums, packageVersion, requireCommand, requireFile, run, sourceState, stageApp } from './common.mjs'
import { assertCustomerPayload } from './windows/payload-guard.mjs'

export const STABLE_APP_ID = '{8C5C39E5-F548-4A4A-86E6-F0C65B0A3D11}'

export function stableInstallerName(version) {
  return `Rume-${version}-windows-x64-setup.exe`
}

const version = packageVersion()
export async function buildStableWindows() {
  const work = join(DIST, 'stable-work', `build-${Date.now()}`)
  const stage = join(work, 'stage')
  const source = sourceState()
  assert.equal(source.dirty, false, 'stable release build must use clean source')
  assert.ok(source.commit && source.tree, 'stable release build requires exact Git provenance')
  if (process.env.EXPECTED_COMMIT) assert.equal(source.commit, process.env.EXPECTED_COMMIT)
  const shasums = await loadNodeShasums()
  run('node', [join(ROOT, 'scripts', 'packaging', 'build-icons.mjs')])
  const archive = await downloadNode({ archiveName: `node-v${NODE_VERSION}-win-x64.zip`, shasums })
  await stageApp(stage)
  const hostOut = join(stage, 'app', 'desktop', 'native')
  run('dotnet', ['publish', join(ROOT, 'scripts', 'packaging', 'windows', 'host'), '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-o', hostOut])
  assertCustomerPayload(stage)
  await mkdir(join(stage, 'runtime'), { recursive: true })
  await mkdir(join(stage, 'bin'), { recursive: true })
  const unpack = join(work, 'runtime')
  await mkdir(unpack, { recursive: true })
  run('tar', ['-xf', archive, '-C', unpack])
  await cp(join(unpack, `node-v${NODE_VERSION}-win-x64`, 'node.exe'), join(stage, 'runtime', 'node.exe'))
  await cp(join(unpack, `node-v${NODE_VERSION}-win-x64`, 'LICENSE'), join(stage, 'runtime', 'LICENSE'))
  assertCustomerPayload(stage)
  await cp(join(ROOT, 'scripts', 'packaging', 'windows', 'rume.cmd'), join(stage, 'bin', 'habiff-rume.cmd'))
  await cp(join(ROOT, 'scripts', 'packaging', 'windows', 'rume-root.cmd'), join(stage, 'rume.cmd'))
  await cp(join(ROOT, 'scripts', 'packaging', 'windows', 'rume.ico'), join(stage, 'rume.ico'))
  // The private runner has a verified .NET SDK but no verified Go toolchain.
  // Public 0.2.0 used setup-go on GitHub-hosted runners; building the same
  // launcher contract through the verified .NET SDK avoids that dependency.
  // Fail early with the real errno/tool path instead of `exited with null`.
  const iscc = findInnoSetup()
  requireCommand('dotnet', { purpose: 'the native WebView2 host and stable launcher', installHint: 'Install the .NET 8 SDK on this runner.' })
  requireCommand(process.execPath, { purpose: 'the packaging scripts' })
  requireCommand('tar', { purpose: 'extracting the bundled Node.js runtime' })
  requireFile(iscc, { purpose: 'the stable Windows installer', installHint: 'Install Inno Setup 6 or set ISCC to its ISCC.exe path.' })
  const launcherProject = join(ROOT, 'scripts', 'packaging', 'windows', 'stable-launcher')
  const publishLauncher = (outputType, destination) => {
    const out = join(work, `launcher-${outputType.toLowerCase()}`)
    run('dotnet', ['publish', launcherProject, '-c', 'Release', '-r', 'win-x64', '--self-contained', 'true', '-o', out, `-p:LauncherOutputType=${outputType}`])
    return cp(join(out, 'StableLauncher.exe'), destination)
  }
  await mkdir(join(stage, 'bin'), { recursive: true })
  await publishLauncher('Exe', join(stage, 'bin', 'habiff-rume.exe'))
  await publishLauncher('WinExe', join(stage, 'rume.exe'))
  await writeFile(join(stage, 'INSTALL-README.txt'), `Rume ${version}\r\n\r\nOpen Rume from the Start Menu or run: rume desktop\r\nCommand line: habiff-rume --help\r\n\r\nPersonal and noncommercial use is free under PolyForm Noncommercial 1.0.0.\r\nCommercial use requires a separate license: victor@habiff.si\r\n`)
  const outputDir = join(work, 'output')
  await mkdir(outputDir, { recursive: true })
  run(iscc, ['/Qp', `/DMyAppVersion=${version}`, `/DStageDir=${stage}`, `/DOutputDir=${outputDir}`, join(ROOT, 'scripts', 'packaging', 'windows', 'rume-stable.iss')])
  const built = join(outputDir, stableInstallerName(version))
  const destination = join(DIST, 'stable-windows', stableInstallerName(version))
  await cp(built, destination)
  const bytes = await readFile(destination)
  const receipt = { commit: source.commit, tree: source.tree, version, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
  await writeFile(join(DIST, 'stable-windows', 'build-receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(receipt)
  return receipt
}

if (process.argv[1]?.endsWith('build-windows-stable.mjs')) {
  await buildStableWindows()
}
