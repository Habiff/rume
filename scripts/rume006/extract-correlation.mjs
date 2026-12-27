#!/usr/bin/env node
import assert from 'node:assert/strict'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import {
  BEGIN_MARKER,
  END_MARKER,
  READBACK_PREFIX,
  sha256,
  validateCorrelationBytes,
  EXPECTED_JOB_ID,
} from './correlation-evidence.mjs'

const [logArg, outArg] = process.argv.slice(2)
assert.ok(logArg && outArg, 'usage: extract-correlation.mjs <preserved-manager-log> <output-directory>')
const expectedJobId = process.env.RUME006_HARNESS_JOB_ID || EXPECTED_JOB_ID
assert.ok(expectedJobId.length > 0, 'RUME006_HARNESS_JOB_ID must not be empty')
const logPath = resolve(logArg)
const outDir = resolve(outArg)
mkdirSync(outDir, { recursive: true })

const log = readFileSync(logPath)
const beginLine = Buffer.from(BEGIN_MARKER + '\n', 'ascii')
const endLine = Buffer.from(END_MARKER + '\n', 'ascii')
const readbackPrefix = Buffer.from(READBACK_PREFIX, 'ascii')

function uniqueLineIndex(haystack, needle, label) {
  const first = haystack.indexOf(needle)
  assert.notEqual(first, -1, `${label} marker is missing`)
  assert.equal(haystack.indexOf(needle, first + 1), -1, `${label} marker is not unique`)
  assert.ok(first === 0 || haystack[first - 1] === 10, `${label} marker must start on its own line`)
  return first
}

const beginAt = uniqueLineIndex(log, beginLine, 'BEGIN')
const endAt = uniqueLineIndex(log, endLine, 'END')
assert.ok(endAt > beginAt, 'END marker precedes BEGIN marker')
const extracted = log.subarray(beginAt + beginLine.length, endAt)
assert.equal(extracted.includes(beginLine), false, 'BEGIN marker leaked into JSONL')
assert.equal(extracted.includes(endLine), false, 'END marker leaked into JSONL')
const inLane = validateCorrelationBytes(extracted, expectedJobId)

const readbackAt = log.indexOf(readbackPrefix)
assert.notEqual(readbackAt, -1, 'in-lane readback line is missing')
assert.equal(log.indexOf(readbackPrefix, readbackAt + readbackPrefix.length), -1, 'in-lane readback line is not unique')
const readbackEnd = log.indexOf(10, readbackAt)
assert.notEqual(readbackEnd, -1, 'in-lane readback line has no LF')
const readback = JSON.parse(log.subarray(readbackAt + readbackPrefix.length, readbackEnd).toString('utf8'))
assert.equal(readback.v, 1)
assert.equal(readback.ok, true)
assert.equal(readback.san, true)
assert.equal(readback.bytes, extracted.length, 'extracted byte count differs from in-lane readback')
assert.equal(sha256(extracted), readback.sha256, 'extracted SHA-256 differs from in-lane readback')
assert.equal(readback.sha256, inLane.sha256)
assert.equal(readback.job, expectedJobId, 'in-lane readback job differs')
assert.equal(inLane.jobId, expectedJobId)

const rawPath = join(outDir, 'correlation.raw.jsonl')
const extractionPath = join(outDir, 'correlation-manager-log-extraction.jsonl')
const preservedLogPath = join(outDir, 'manager-log.preserved.txt')
const receiptPath = join(outDir, 'correlation-extraction-receipt.json')
writeFileSync(rawPath, extracted)
writeFileSync(extractionPath, extracted)
if (resolve(logPath) !== resolve(preservedLogPath)) copyFileSync(logPath, preservedLogPath)
assert.ok(readFileSync(rawPath).equals(extracted), 'raw JSONL write/read-back differs')
assert.ok(readFileSync(extractionPath).equals(extracted), 'manager extraction write/read-back differs')

const receipt = {
  schema: 'rume006-correlation-extraction/v3',
  ok: true,
  managerLog: {
    source: logPath,
    preserved: preservedLogPath,
    bytes: log.length,
    sha256: sha256(log),
  },
  extractionMethod: 'byte slice between unique LF-delimited BEGIN/END marker lines; no trim, split, or newline conversion',
  extractionCommand: process.argv.join(' '),
  markers: { begin: BEGIN_MARKER, end: END_MARKER },
  rawJsonl: {
    file: rawPath,
    bytes: extracted.length,
    sha256: sha256(extracted),
  },
  managerLogExtraction: {
    file: extractionPath,
    bytes: extracted.length,
    sha256: sha256(extracted),
  },
  inLaneReadback: readback,
  validation: {
    lines: inLane.lines,
    stages: inLane.stages,
    jobId: inLane.jobId,
    sanitized: true,
    markerLinesExcluded: true,
    extractedBytesEqualInLaneBytes: true,
    equalityAssertion: 'length and SHA-256 match the independent in-lane readback; raw and extracted files both read back to the same bytes',
  },
}
writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8')
console.log(JSON.stringify({
  ok: true,
  bytes: extracted.length,
  sha256: sha256(extracted),
  lines: inLane.lines,
  extractedBytesEqualInLaneBytes: true,
  receipt: receiptPath,
}))