#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const outDir = resolve(process.argv[2] || 'correlation-extraction-selftest')
mkdirSync(outDir, { recursive: true })
const here = fileURLToPath(new URL('.', import.meta.url))
const extractor = join(here, 'extract-correlation.mjs')
const runId = process.env.RUME006_HARNESS_JOB_ID || 'synthetic-rume006-job-0001'
assert.ok(runId.length > 0, 'RUME006_HARNESS_JOB_ID must not be empty')

function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

// Deterministic synthetic pre-admission sample. This proves manager-log
// formatting and offline extraction only; it is not AWS runtime evidence.
const rows = [
  {
    jobId: runId,
    questionNonce: 'r6-14-question-nonce',
    resultNonce: null,
    questionId: '11111111-1111-4111-8111-111111111111',
    threadId: '22222222-2222-4222-8222-222222222222',
    deliveryIds: ['33333333-3333-4333-8333-333333333333'],
    resultMessageId: null,
    wakeEventIds: ['11111111-1111-4111-8111-111111111111'],
    stage: 'EVENT_ACK',
    observedAt: '2026-12-27T07:00:00.000Z',
  },
  {
    jobId: runId,
    questionNonce: 'r6-10-question-nonce',
    resultNonce: 'r6-15-result-nonce',
    questionId: '44444444-4444-4444-8444-444444444444',
    threadId: '55555555-5555-4555-8555-555555555555',
    deliveryIds: ['66666666-6666-4666-8666-666666666666'],
    resultMessageId: '77777777-7777-4777-8777-777777777777',
    wakeEventIds: [],
    stage: 'RESULT_COMPLETE',
    observedAt: '2026-12-27T07:00:01.000Z',
  },
]
const raw = Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
const rawSha = sha256(raw)
const readback = {
  v: 1,
  ok: true,
  san: true,
  job: runId,
  bytes: raw.length,
  sha256: rawSha,
  lines: 2,
  stages: 'EVENT_ACK,RESULT_COMPLETE',
  raw: 'correlation.jsonl',
  rawCopy: 'correlation.raw.jsonl',
}
const begin = 'RUME006_CORRELATION_JSONL_BEGIN_V3_6C4E478C'
const end = 'RUME006_CORRELATION_JSONL_END_V3_6C4E478C'
const managerPrefix = [
  'BUILD_BOX_BUILD_START',
  'G0_NOOP_STOP_DRAIN_BEGIN',
  'G0_NOOP_STOP_DRAIN=OK wait_rc=143',
  'IDENTITY phase=pre-install head=synthetic tree=synthetic manifest=synthetic files=20 clean=true',
  'SYNTAX_OK',
  'STAGE_OK=npm-ci RC=0',
  'IDENTITY phase=post-install head=synthetic tree=synthetic manifest=synthetic files=20 clean=true',
  'STAGE_OK=npm-test RC=0',
  'STAGE_OK=rume006-frozen RC=0',
  'STAGE_OK=rume006-controls RC=0',
  `CORRELATION_READBACK_OK bytes=${raw.length} sha256=${rawSha} lines=2 sanitized=true`,
  `CORRELATION_READBACK ${JSON.stringify(readback)}`,
  `CORRELATION_RAW_SHA256 ${rawSha}`,
  `CORRELATION_RAWCOPY_SHA256 ${rawSha}`,
  begin,
  '',
].join('\n')
const managerLog = Buffer.concat([
  Buffer.from(managerPrefix, 'utf8'),
  raw,
  Buffer.from(
    end +
      '\nCORRELATION_SYNTHETIC_RUN_ID=' +
      runId +
      '\nCORRELATION_MANAGER_LIMIT=2500\n' +
      'STAGE_OK=npm-audit RC=0\n' +
      'STAGE_OK=typecheck RC=0\n' +
      'STAGE_OK=build RC=0\n' +
      'STAGE_OK=static RC=0\n' +
      'STAGE_OK=npm-pack RC=0\n' +
      '--EV--\n' +
      'BASELINE tests=106 pass=106 fail=0\n' +
      'FROZEN tests=3 pass=3 fail=0\n' +
      'CONTROLS tests=4 pass=4 fail=0\n' +
      'AUDIT found 0 vulnerabilities\n' +
      'STATIC release/security static checks passed\n' +
      'VER=habiff-rume-0.4.0.tgz BYTES=142240 SHA256=d64546274eda6d32a175f4309417cd88fc6cf44c59f775a2a8b60e45e9a8c3af\n' +
      'META clean=false dirty=false sha=synthetic tree=synthetic version=0.4.0 versionMatches=true\n' +
      'EVIDENCE=/tmp/rume006-evidence CORRELATION=/tmp/rume006-correlation-output\n' +
      '--END--\n',
    'utf8',
  ),
])
const sampleLog = join(outDir, 'manager-log.sample.txt')
const sourceRaw = join(outDir, 'source-correlation.jsonl')
writeFileSync(sampleLog, managerLog)
writeFileSync(sourceRaw, raw)

const extractionDir = join(outDir, 'extracted-result')
const command = [process.execPath, extractor, sampleLog, extractionDir]
await execFileAsync(command[0], command.slice(1), {
  encoding: 'utf8',
  timeout: 10_000,
  windowsHide: true,
})
const receiptPath = join(extractionDir, 'correlation-extraction-receipt.json')
const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'))
const extracted = readFileSync(join(extractionDir, 'correlation-manager-log-extraction.jsonl'))
const rawCopy = readFileSync(join(extractionDir, 'correlation.raw.jsonl'))
assert.ok(extracted.equals(raw), 'manager extraction differs from source JSONL')
assert.ok(rawCopy.equals(raw), 'raw extraction copy differs from source JSONL')
assert.equal(receipt.rawJsonl.bytes, raw.length)
assert.equal(receipt.rawJsonl.sha256, rawSha)
assert.equal(receipt.managerLogExtraction.bytes, raw.length)
assert.equal(receipt.managerLogExtraction.sha256, rawSha)
assert.equal(receipt.inLaneReadback.bytes, raw.length)
assert.equal(receipt.inLaneReadback.sha256, rawSha)
assert.equal(receipt.validation.extractedBytesEqualInLaneBytes, true)
assert.equal(receipt.validation.markerLinesExcluded, true)
assert.equal(extracted.includes(Buffer.from(begin)), false)
assert.equal(extracted.includes(Buffer.from(end)), false)

async function expectFailure(name, mutate) {
  const badPath = join(outDir, `${name}.log`)
  const bad = mutate(Buffer.from(managerLog))
  writeFileSync(badPath, bad)
  const badOut = join(outDir, `${name}-out`)
  let rejection
  try {
    await execFileAsync(process.execPath, [extractor, badPath, badOut], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    })
  } catch (error) {
    rejection = error
  }
  assert.ok(rejection, `${name} negative control unexpectedly passed`)
  assert.notEqual(rejection.code, 0, `${name} negative control exit code was zero`)
  return {
    name,
    rejected: true,
    status: rejection.code,
    reason: String(rejection.stderr || rejection.stdout || rejection.message).trim().split('\n').filter((line) => line.includes('AssertionError') || line.includes('marker') || line.includes('differs') || line.includes('unexpected')).at(-1)?.slice(0, 240) || 'rejected',
  }
}

const negativeControls = await Promise.all([
  expectFailure('missing-end-marker', (value) => Buffer.from(value.toString('utf8').replace(end + '\n', ''), 'utf8')),
  expectFailure('duplicate-begin-marker', (value) => Buffer.from(value.toString('utf8').replace(begin + '\n', begin + '\n' + begin + '\n'), 'utf8')),
  expectFailure('stale-readback-hash', (value) => {
    const text = value.toString('utf8')
    const start = text.indexOf('CORRELATION_READBACK ') + 'CORRELATION_READBACK '.length
    const end = text.indexOf('\n', start)
    const receipt = JSON.parse(text.slice(start, end))
    receipt.sha256 = '0'.repeat(64)
    return Buffer.from(text.slice(0, start) + JSON.stringify(receipt) + text.slice(end), 'utf8')
  }),
  expectFailure('altered-payload-bytes', (value) => {
    const text = value.toString('utf8')
    return Buffer.from(text.replace('r6-15-result-nonce', 'r6-15-result-noncX'), 'utf8')
  }),
])

const result = {
  schema: 'rume006-offline-extraction-selftest/v3',
  ok: true,
  syntheticOnly: true,
  note: 'Pre-admission formatting/extraction proof only. Not an AWS runtime result.',
  command: command.join(' '),
  managerLogSample: sampleLog,
  managerLogBytes: managerLog.length,
  managerLogSha256: sha256(managerLog),
  sourceRawJsonl: sourceRaw,
  rawJsonlBytes: raw.length,
  rawJsonlSha256: rawSha,
  extractedBytes: extracted.length,
  extractedSha256: sha256(extracted),
  extractedBytesEqualSourceBytes: true,
  extractedBytesEqualInLaneReadbackBytes: true,
  markerLinesExcluded: true,
  receipt: receiptPath,
  negativeControls,
}
writeFileSync(join(outDir, 'selftest-result.json'), JSON.stringify(result, null, 2) + '\n', 'utf8')
console.log(JSON.stringify(result, null, 2))