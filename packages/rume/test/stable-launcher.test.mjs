// Stable launcher contract and build-tool diagnostics.
// run305/task323 failed at launcher packaging because the private runner has
// no verified Go toolchain. Public 0.2.0 used actions/setup-go@v5; the stable
// migration must use the verified .NET toolchain and report real spawn errors.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { commandInfo, findInnoSetup, requireCommand, run } from '../../../scripts/packaging/common.mjs'

const read = path => readFileSync(new URL(`../../../scripts/packaging/${path}`, import.meta.url), 'utf8')

test('stable launcher preserves the desktop entry contract', () => {
  const source = read('windows/stable-launcher/Program.cs')
  assert.ok(source.includes('args.Length == 0 ? new[] { "desktop" } : args'))
  assert.ok(source.includes('Path.GetFileName(dir), "bin"'))
  assert.ok(source.includes('Path.Combine(root, "runtime", "node.exe")'))
  assert.ok(source.includes('Path.Combine(root, "app", "bin", "habiff-rume.mjs")'))
  assert.ok(source.includes('launch.Environment["HABIFF_RUME_LAUNCHER"] = exe'))
  assert.ok(source.includes('launch.Environment["HABIFF_RUME_BUNDLED_NODE"] = node'))
  assert.ok(source.includes('launch.ArgumentList.Add(cli)'))
  assert.ok(source.includes('child.ExitCode'))
  const project = read('windows/stable-launcher/StableLauncher.csproj')
  assert.ok(project.includes('<OutputType>$(LauncherOutputType)</OutputType>'))
  assert.ok(project.includes('<PublishSingleFile>true</PublishSingleFile>'))
})

test('stable packaging uses verified .NET launcher, not an unverified Go path', () => {
  const build = read('build-windows-stable.mjs')
  assert.ok(build.includes("requireCommand('dotnet'"))
  assert.ok(build.includes("requireCommand('tar'"))
  assert.ok(build.includes("requireFile(iscc"))
  assert.ok(build.includes("publishLauncher('Exe'"))
  assert.ok(build.includes("publishLauncher('WinExe'"))
  assert.ok(build.includes("stable-launcher"))
  assert.ok(!build.includes("run('go'"), 'stable build must not require an unverified Go toolchain')
  assert.ok(!build.includes('GOOS'))
  const iss = read('windows/rume-stable.iss')
  assert.ok(iss.includes('Filename: "{app}\\rume.exe"; Parameters: "desktop"'))
})

test('run reports real spawn errno instead of masking it as null', () => {
  assert.throws(
    () => run('definitely-not-a-rume-tool-451', ['a', 'b']),
    error => {
      assert.match(error.message, /Could not execute definitely-not-a-rume-tool-451/)
      assert.match(error.message, /ENOENT/)
      assert.match(error.message, /errno -2/)
      assert.doesNotMatch(error.message, /exited with null/)
      return true
    },
  )
})

test('requireCommand fails early with purpose and install hint', () => {
  const missing = commandInfo('definitely-not-a-rume-tool-451')
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'ENOENT')
  assert.throws(
    () => requireCommand('definitely-not-a-rume-tool-451', { purpose: 'the native launcher', installHint: 'Install the verified toolchain.' }),
    /native launcher.*ENOENT.*Install the verified toolchain/s,
  )
  assert.equal(commandInfo(process.execPath).ok, true)
})

test('Inno Setup discovery covers per-user and Program Files installs', () => {
  assert.equal(
    findInnoSetup({ ISCC: 'C:\\tools\\ISCC.exe', LOCALAPPDATA: 'C:\\Users\\QA\\AppData\\Local' }),
    'C:\\tools\\ISCC.exe',
  )
  assert.equal(
    findInnoSetup({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }),
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
  )
  assert.equal(
    findInnoSetup({ ProgramFiles: 'C:\\Program Files' }),
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe',
  )
  assert.equal(
    findInnoSetup({ LOCALAPPDATA: 'C:\\Users\\QA\\AppData\\Local' }),
    'C:\\Users\\QA\\AppData\\Local\\Programs\\Inno Setup 6\\ISCC.exe',
  )
})
