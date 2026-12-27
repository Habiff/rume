#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { validateCorrelationBytes } from './correlation-evidence.mjs'

const [inputArg, receiptArg, rawCopyArg] = process.argv.slice(2)
assert.ok(inputArg && receiptArg && rawCopyArg, 'usage: verify-correlation.mjs <in-lane.jsonl> <readback.json> <raw-copy.jsonl>')
const expectedJobId = process.env.RUME006_HARNESS_JOB_ID || 'synthetic-rume006-job-0001'
assert.ok(expectedJobId.length > 0, 'RUME006_HARNESS_JOB_ID must not be empty')

const input = resolve(inputArg)
const receiptPath = resolve(receiptArg)
const rawCopyPath = resolve(rawCopyArg)
const raw = readFileSync(input)
const result = validateCorrelationBytes(raw, expectedJobId)

// This is an independent read-back of the bytes written by the test process.
// The copy also gives the lane a plain raw artifact before manager extraction.
writeFileSync(rawCopyPath, raw)
assert.ok(readFileSync(rawCopyPath).equals(raw), 'independent raw read-back copy differs')

const receipt = {
  v: 1,
  ok: true,
  san: result.sanitized,
  job: result.jobId,
  bytes: result.bytes,
  sha256: result.sha256,
  lines: result.lines,
  stages: result.stages.join(','),
  raw: 'correlation.jsonl',
  rawCopy: 'correlation.raw.jsonl',
}
writeFileSync(receiptPath, JSON.stringify(receipt) + '\n', 'utf8')
console.log(`CORRELATION_READBACK_OK bytes=${result.bytes} sha256=${result.sha256} lines=${result.lines} sanitized=true`)