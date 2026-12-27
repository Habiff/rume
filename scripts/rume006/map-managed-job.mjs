#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { sha256 } from './correlation-evidence.mjs'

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

const jobEnvelope = JSON.parse(readFileSync(resolve(jobArg), 'utf8'))
const job = jobEnvelope.job || jobEnvelope
const extraction = JSON.parse(readFileSync(resolve(extractionArg), 'utf8'))
assert.equal(job.id && /^[0-9a-f-]{36}$/.test(job.id), true, 'manager job id is missing')
assert.equal(typeof job.command_id, 'string', 'manager command id is missing')
assert.ok(job.command_id.length > 0, 'manager command id is empty')
assert.equal(typeof job.lane_id, 'string', 'manager lane id is missing')
assert.ok(job.lane_id.length > 0, 'manager lane id is empty')
assert.equal(job.commit, expectedSha, 'manager job commit differs from successor')
assert.equal(extraction.ok, true, 'correlation extraction did not pass')
assert.equal(extraction.schema, 'rume006-correlation-extraction/v3')
assert.equal(extraction.validation.jobId, syntheticRunId, 'synthetic run id differs')
assert.equal(extraction.validation.sanitized, true)
assert.equal(extraction.validation.markerLinesExcluded, true)
assert.equal(extraction.validation.extractedBytesEqualInLaneBytes, true)

const raw = extraction.rawJsonl
const manager = extraction.managerLogExtraction
const readback = extraction.inLaneReadback
for (const [label, value] of [['raw', raw], ['manager extraction', manager], ['in-lane readback', readback]]) {
  assert.equal(typeof value.bytes, 'number', `${label} byte count missing`)
  assert.match(value.sha256 || '', /^[0-9a-f]{64}$/, `${label} SHA-256 missing`)
}
assert.equal(raw.bytes, manager.bytes, 'raw and manager extraction byte counts differ')
assert.equal(raw.bytes, readback.bytes, 'raw and in-lane readback byte counts differ')
assert.equal(raw.sha256, manager.sha256, 'raw and manager extraction SHA-256 differ')
assert.equal(raw.sha256, readback.sha256, 'raw and in-lane readback SHA-256 differ')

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
    jobRecordSha256: sha256(Buffer.from(JSON.stringify(jobEnvelope), 'utf8')),
  },
  correlation: {
    rawBytes: raw.bytes,
    rawSha256: raw.sha256,
    managerExtractionBytes: manager.bytes,
    managerExtractionSha256: manager.sha256,
    readbackSha256: readback.sha256,
    extractionReceipt: resolve(extractionArg),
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
