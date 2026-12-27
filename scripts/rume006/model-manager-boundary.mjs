#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { BEGIN_MARKER, END_MARKER } from './correlation-evidence.mjs'

const [outDirArg, rawArg, readbackArg, managerArg, limitArg] = process.argv.slice(2)
assert.ok(
  outDirArg && rawArg && readbackArg && managerArg,
  'usage: model-manager-boundary.mjs <out-dir> <raw.jsonl> <readback.json> <manager-evidence.json> [limit]',
)
const outDir = resolve(outDirArg)
const raw = readFileSync(resolve(rawArg))
const readback = readFileSync(resolve(readbackArg))
const manager = JSON.parse(readFileSync(resolve(managerArg), 'utf8'))
const limit = Number(limitArg || 2500)
assert.ok(Number.isInteger(limit) && limit > 0)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
assert.match(manager.head || '', /^[0-9a-f]{40}$/)
assert.match(manager.tree || '', /^[0-9a-f]{40}$/)
assert.match(manager.manifestSha || '', /^[0-9a-f]{64}$/)
const readbackJson = JSON.parse(readback.toString('utf8'))
const rawSha = sha(raw)
assert.equal(readbackJson.bytes, raw.length)
assert.equal(readbackJson.sha256, rawSha)

const identity = (phase) =>
  `IDENTITY phase=${phase} head=${manager.head} tree=${manager.tree} manifest=${manager.manifestSha} files=${manager.files} clean=true`
const emitScript = resolve('scripts/rume006/emit-correlation.sh')
const bashBin = process.platform === 'win32' ? 'C:\\Program Files\\Git\\bin\\bash.exe' : 'bash'
mkdirSync(outDir, { recursive: true })
const correlationDir = dirname(resolve(readbackArg))
const evidenceDir = resolve(rawArg, '..')
writeFileSync(join(evidenceDir, 'correlation.raw.jsonl'), raw)
const emitted = execFileSync(
  bashBin,
  [emitScript, correlationDir, evidenceDir, readbackJson.job, String(limit)],
  { encoding: 'utf8' },
)
const prefix = [
  'BUILD_BOX_BUILD_START\n',
  'G0_NOOP_STOP_DRAIN_BEGIN\n',
  'G0_NOOP_STOP_DRAIN=OK wait_rc=143\n',
  identity('pre-install') + '\n',
  'SYNTAX_OK\n',
  'STAGE_OK=npm-ci RC=0\n',
  identity('post-install') + '\n',
  'STAGE_OK=npm-test RC=0\n',
  'STAGE_OK=rume006-frozen RC=0\n',
  'STAGE_OK=rume006-controls RC=0\n',
  `CORRELATION_READBACK_OK bytes=${raw.length} sha256=${rawSha} lines=2 sanitized=true\n`,
].join('')
const managerLog = Buffer.concat([Buffer.from(prefix), Buffer.from(emitted)])
const beginAt = managerLog.indexOf(Buffer.from(BEGIN_MARKER + '\n'))
const endAt = managerLog.indexOf(Buffer.from(END_MARKER + '\n'))
assert.ok(beginAt >= 0 && endAt >= 0)
const endExclusive = endAt + Buffer.byteLength(END_MARKER + '\n')
assert.ok(endExclusive <= limit, `END marker at ${endExclusive} exceeds ${limit}`)
assert.ok(managerLog.includes(raw), 'full raw JSONL is not present before the boundary')
const result = {
  schema: 'rume006-manager-boundary-model/v2',
  syntheticOnly: true,
  limit,
  beginOffset: beginAt,
  endOffsetExclusive: endExclusive,
  managerLogBytes: managerLog.length,
  managerLogSha256: sha(managerLog),
  rawJsonlBytes: raw.length,
  rawJsonlSha256: rawSha,
  markerBytes: endExclusive - beginAt,
  completeMarkedJsonlBeforeBoundary: endExclusive <= limit,
  rawJsonlFullyBeforeBoundary: beginAt + Buffer.byteLength(BEGIN_MARKER + '\n') + raw.length <= endAt,
  exactProductionEmitter: true,
}
writeFileSync(join(outDir, 'manager-log.synthetic.txt'), managerLog)
writeFileSync(join(outDir, 'manager-boundary-receipt.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result, null, 2))
