#!/usr/bin/env node
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { BEGIN_MARKER, END_MARKER, READBACK_PREFIX, validateCorrelationBytes } from './correlation-evidence.mjs'

export function verifyManagerChain({ logPath, rawPath, extractionPath, expectedJobId }) {
  const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const read = (path, label) => {
    const file = resolve(path)
    assert.equal(existsSync(file), true, `${label} does not exist: ${file}`)
    return { file, bytes: readFileSync(file) }
  }
  const log = read(logPath, 'preserved manager log')
  const raw = read(rawPath, 'raw JSONL')
  const extraction = read(extractionPath, 'manager extraction')
  const begin = Buffer.from(BEGIN_MARKER + '\n')
  const end = Buffer.from(END_MARKER + '\n')
  const beginAt = log.bytes.indexOf(begin)
  const endAt = log.bytes.indexOf(end)
  assert.ok(beginAt >= 0, 'BEGIN marker missing from preserved manager log')
  assert.ok(endAt > beginAt, 'END marker missing or precedes BEGIN')
  assert.equal(log.bytes.indexOf(begin, beginAt + 1), -1, 'BEGIN marker is not unique')
  assert.equal(log.bytes.indexOf(end, endAt + 1), -1, 'END marker is not unique')
  const reExtracted = log.bytes.subarray(beginAt + begin.length, endAt)
  const validated = validateCorrelationBytes(reExtracted, expectedJobId)
  assert.ok(reExtracted.equals(raw.bytes), 'raw JSONL does not match re-extraction from preserved manager log')
  assert.ok(reExtracted.equals(extraction.bytes), 'manager extraction does not match re-extraction from preserved manager log')

  const prefix = Buffer.from(READBACK_PREFIX, 'ascii')
  const readbackAt = log.bytes.indexOf(prefix)
  assert.notEqual(readbackAt, -1, 'in-lane readback line is missing from preserved manager log')
  assert.equal(log.bytes.indexOf(prefix, readbackAt + prefix.length), -1, 'in-lane readback line is not unique')
  const readbackEnd = log.bytes.indexOf(10, readbackAt)
  assert.notEqual(readbackEnd, -1, 'in-lane readback line has no LF')
  const readback = JSON.parse(log.bytes.subarray(readbackAt + prefix.length, readbackEnd).toString('utf8'))
  assert.equal(readback.bytes, reExtracted.length, 'in-lane readback byte count differs')
  assert.equal(readback.sha256, validated.sha256, 'in-lane readback SHA-256 differs')
  assert.equal(readback.job, expectedJobId, 'in-lane readback job differs')
  return {
    schema: 'rume006-manager-chain-verification/v1',
    ok: true,
    syntheticOnly: true,
    managerLog: { file: log.file, bytes: log.bytes.length, sha256: sha256(log.bytes) },
    rawJsonl: { file: raw.file, bytes: raw.bytes.length, sha256: sha256(raw.bytes) },
    managerExtraction: { file: extraction.file, bytes: extraction.bytes.length, sha256: sha256(extraction.bytes) },
    inLaneReadback: readback,
    reExtractedBytes: reExtracted.length,
    reExtractedSha256: validated.sha256,
    byteIdentity: true,
    jobId: expectedJobId,
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const [logArg, rawArg, extractionArg, outArg] = process.argv.slice(2)
  assert.ok(logArg && rawArg && extractionArg && outArg, 'usage: verify-manager-chain.mjs <manager-log> <raw.jsonl> <manager-extraction.jsonl> <output.json>')
  const result = verifyManagerChain({
    logPath: logArg,
    rawPath: rawArg,
    extractionPath: extractionArg,
    expectedJobId: process.env.RUME006_HARNESS_JOB_ID || 'synthetic-rume006-job-0001',
  })
  writeFileSync(resolve(outArg), JSON.stringify(result, null, 2) + '\n', 'utf8')
  console.log(JSON.stringify(result))
}
