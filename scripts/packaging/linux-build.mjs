import { copyFile, mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DIST, ROOT, packageVersion, run } from './common.mjs'

const arch = process.env.RUME_ARCH === 'arm64' ? 'arm64' : 'x64'
const work = await mkdtemp(join(tmpdir(), `rume-linux-${arch}-build-`))
await mkdir(DIST, { recursive: true })
process.env.RUME_BUILD_WORK = work
run('node', [join(ROOT, 'scripts', 'packaging', 'build-linux.mjs')])
const copied = []
for (const ext of ['deb', 'rpm']) {
  const source = join(work, `Rume-${packageVersion()}-linux-${arch}.${ext}`)
  const destination = join(DIST, `Rume-${packageVersion()}-linux-${arch}.${ext}`)
  try {
    await copyFile(source, destination)
    copied.push(destination)
    console.log(destination)
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}
if (!copied.length) throw new Error('The Linux package build produced no installable artifacts.')
console.log(`Build workspace: ${work}`)
