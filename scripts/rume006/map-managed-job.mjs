#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sha256 } from './correlation-evidence.mjs'
import { verifyManagerChain } from './verify-manager-chain.mjs'

const [jobArg, extractionArg, outArg] = process.argv.slice(2)
assert.ok(
  jobArg && extractionArg && outArg,
  'usage: map-managed-job.mjs <manager-job.json> <correlation-extraction-receipt.json> <output.json>',
)
const expectedSha = process.env.RUME006_SHA
const expectedTree = process.env.RUME006_TREE
const syntheticRunId = process.env.RUME006_HARNESS_JOB_ID || 'synthetic-rume006-job-0001'
assert.match(expectedSha || '', /^[0-9a-f]{40}$/, 'RUME006_SHA must be the exact 40-character commit')
assert.match(expectedTree || '', /^[0-9a-f]{40}$/, 'RUME006_TREE must be the exact 40-character tree')
assert.ok(syntheticRunId.length > 0, 'RUME006_HARNESS_JOB_ID must not be empty')

const readJson = (path, label) => {
  const resolved = resolve(path)
  assert.equal(existsSync(resolved), true, `${label} file does not exist: ${resolved}`)
  return { path: resolved, bytes: readFileSync(resolved) }
}
const verifyHash = (bytes, expected, label) => {
  assert.equal(typeof expected.bytes, 'number', `${label} byte count missing`)
  assert.match(expected.sha256 || '', /^[0-9a-f]{64}$/, `${label} SHA-256 missing`)
  assert.equal(bytes.length, expected.bytes, `${label} byte count differs`)
  const actual = createHash('sha256').update(bytes).digest('hex')
  assert.equal(actual, expected.sha256, `${label} SHA-256 differs`)
  return actual
}

const jobFile = readJson(jobArg, 'manager job record')
const jobEnvelope = JSON.parse(jobFile.bytes.toString('utf8'))
const job = jobEnvelope.job || jobEnvelope
const extractionFile = readJson(extractionArg, 'correlation extraction receipt')
const extraction = JSON.parse(extractionFile.bytes.toString('utf8'))
assert.equal(extraction.ok, true, 'correlation extraction did not pass')
assert.equal(extraction.schema, 'rume006-correlation-extraction/v3')
assert.equal(extraction.validation.jobId, syntheticRunId, 'synthetic run id differs')
assert.equal(extraction.validation.sanitized, true)
assert.equal(extraction.validation.markerLinesExcluded, true)
assert.equal(extraction.validation.extractedBytesEqualInLaneBytes, true)
assert.equal(job.id && /^[0-9a-f-]{36}$/.test(job.id), true, 'manager job id is missing')
assert.equal(typeof job.command_id, 'string', 'manager command id is missing')
assert.ok(job.command_id.length > 0, 'manager command id is empty')
assert.equal(typeof job.lane_id, 'string', 'manager lane id is missing')
assert.ok(job.lane_id.length > 0, 'manager lane id is empty')
assert.equal(job.commit, expectedSha, 'manager job commit differs from successor')

const managerLogSource = readJson(extraction.managerLog?.source, 'manager-log source')
const managerLogPreserved = readJson(extraction.managerLog?.preserved, 'preserved manager log')
const rawJsonl = readJson(extraction.rawJsonl?.file, 'raw JSONL')
const managerExtraction = readJson(extraction.managerLogExtraction?.file, 'manager-log extraction')
const managerLogSourceSha = verifyHash(managerLogSource.bytes, extraction.managerLog, 'manager-log source')
const managerLogPreservedSha = verifyHash(managerLogPreserved.bytes, extraction.managerLog, 'preserved manager log')
assert.equal(managerLogSourceSha, managerLogPreservedSha, 'manager-log source and preserved copy differ')
assert.ok(managerLogSource.bytes.equals(managerLogPreserved.bytes), 'manager-log bytes differ from preserved copy')
const rawSha = verifyHash(rawJsonl.bytes, extraction.rawJsonl, 'raw JSONL')
const extractionSha = verifyHash(managerExtraction.bytes, extraction.managerLogExtraction, 'manager-log extraction')
assert.ok(rawJsonl.bytes.equals(managerExtraction.bytes), 'raw JSONL and manager extraction bytes differ')
assert.equal(rawSha, extractionSha, 'raw JSONL and manager extraction SHA-256 differ')
assert.equal(extraction.rawJsonl.bytes, extraction.managerLogExtraction.bytes)
assert.equal(extraction.rawJsonl.sha256, extraction.managerLogExtraction.sha256)
assert.equal(extraction.inLaneReadback.bytes, rawJsonl.bytes.length)
assert.equal(extraction.inLaneReadback.sha256, rawSha)
const chain = verifyManagerChain({
  logPath: managerLogPreserved.path,
  rawPath: rawJsonl.path,
  extractionPath: managerExtraction.path,
  expectedJobId: syntheticRunId,
})
assert.equal(chain.managerLog.sha256, managerLogPreservedSha)

const mapping = {
  schema: 'rume006-managed-job-mapping/v1',
  syntheticRunId,
  managerJobId: job.id,
  commandId: job.command_id,
  laneId: job.lane_id,
  label: job.label || null,
  attempt: job.attempt,
  terminalStatus: job.terminal_status || job.status,
  source: { commit: expectedSha, tree: expectedTree },
  admission: {
    submittedAt: job.submitted_at || null,
    startedAt: job.started_at || null,
    finishedAt: job.finished_at || null,
    jobRecordSha256: sha256(jobFile.bytes),
  },
  correlation: {
    rawBytes: rawJsonl.bytes.length,
    rawSha256: rawSha,
    managerExtractionBytes: managerExtraction.bytes.length,
    managerExtractionSha256: extractionSha,
    readbackSha256: extraction.inLaneReadback.sha256,
    managerLogSource: managerLogSource.path,
    managerLogPreserved: managerLogPreserved.path,
    managerLogBytes: managerLogSource.bytes.length,
    managerLogSha256: managerLogSourceSha,
    extractionReceipt: extractionFile.path,
    extractionReceiptSha256: sha256(extractionFile.bytes),
  },
  labels: {
    syntheticOnly: true,
    liveProvider: false,
    realRemoteEndpoint: false,
    realModelCalls: false,
  },
}
const output = resolve(outArg)
writeFileSync(output, JSON.stringify(mapping, null, 2) + '\n', 'utf8')
const readbackMapping = JSON.parse(readFileSync(output, 'utf8'))
assert.deepEqual(readbackMapping, mapping)
console.log(JSON.stringify({ ok: true, output, managerJobId: job.id, syntheticRunId }))
