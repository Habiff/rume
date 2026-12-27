import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

export const BEGIN_MARKER = 'RUME006_CORRELATION_JSONL_BEGIN_V3_6C4E478C'
export const END_MARKER = 'RUME006_CORRELATION_JSONL_END_V3_6C4E478C'
export const READBACK_PREFIX = 'CORRELATION_READBACK '
export const EXPECTED_JOB_ID = 'synthetic-rume006-job-0001'

const REQUIRED_KEYS = [
  'deliveryIds',
  'jobId',
  'observedAt',
  'questionNonce',
  'questionId',
  'resultMessageId',
  'resultNonce',
  'stage',
  'threadId',
  'wakeEventIds',
].sort().sort()

const FORBIDDEN_CONTENT = [
  'owner-rume006-token',
  'agent-rume006-shared',
  'agent-alpha-rume006-',
  'agent-beta-rume006-',
  'agent-worker-rume006-',
  'agent-bystander-rume006-',
  'rume006-hmac-secret',
  'SecretProj',
  'SecretTask',
  'IGNORE PREVIOUS',
  'Bearer ',
  BEGIN_MARKER,
  END_MARKER,
]

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0
}

function stringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every(nonEmptyString)
}

export function validateCorrelationBytes(raw, expectedJobId = EXPECTED_JOB_ID) {
  assert.ok(Buffer.isBuffer(raw), 'correlation evidence must be read as bytes')
  assert.ok(raw.length > 0, 'correlation JSONL is empty')
  assert.equal(raw.at(-1), 10, 'correlation JSONL must end with LF')
  assert.equal(raw.includes(13), false, 'correlation JSONL must use LF, not CRLF')
  assert.ok(Buffer.from(raw.toString('utf8'), 'utf8').equals(raw), 'correlation JSONL must be valid UTF-8')

  const text = raw.toString('utf8')
  assert.equal(text.endsWith('\n'), true)
  const lines = text.slice(0, -1).split('\n')
  assert.equal(lines.length, 2, 'expected EVENT_ACK and RESULT_COMPLETE rows')
  assert.ok(lines.every((line) => line.length > 0), 'blank JSONL lines are forbidden')
  for (const forbidden of FORBIDDEN_CONTENT) {
    assert.equal(text.includes(forbidden), false, `sanitized JSONL contains forbidden content: ${forbidden}`)
  }

  const rows = lines.map((line, index) => {
    let row
    try {
      row = JSON.parse(line)
    } catch (error) {
      throw new assert.AssertionError({ message: `invalid JSON on line ${index + 1}: ${error.message}` })
    }
    assert.deepEqual(Object.keys(row).sort(), REQUIRED_KEYS, `unexpected JSONL fields on line ${index + 1}`)
    assert.equal(row.jobId, expectedJobId)
    assert.ok(nonEmptyString(row.questionNonce), 'questionNonce required')
    assert.ok(nonEmptyString(row.questionId), 'questionId required')
    assert.ok(nonEmptyString(row.threadId), 'threadId required')
    assert.ok(stringArray(row.deliveryIds), 'deliveryIds required')
    assert.ok(Array.isArray(row.wakeEventIds) && row.wakeEventIds.every(nonEmptyString), 'wakeEventIds must be strings')
    assert.ok(nonEmptyString(row.observedAt) && !Number.isNaN(Date.parse(row.observedAt)), 'observedAt must be ISO time')
    assert.ok(['EVENT_ACK', 'RESULT_COMPLETE'].includes(row.stage), 'unknown stage')
    if (row.stage === 'EVENT_ACK') {
      assert.equal(row.resultNonce, null)
      assert.equal(row.resultMessageId, null)
    } else {
      assert.ok(nonEmptyString(row.resultNonce), 'resultNonce required at RESULT_COMPLETE')
      assert.ok(nonEmptyString(row.resultMessageId), 'resultMessageId required at RESULT_COMPLETE')
      assert.notEqual(row.resultMessageId, row.questionId)
    }
    return row
  })

  assert.deepEqual(rows.map((row) => row.stage).sort(), ['EVENT_ACK', 'RESULT_COMPLETE'])
  const complete = rows.find((row) => row.stage === 'RESULT_COMPLETE')
  assert.equal(complete.questionNonce, 'r6-10-question-nonce')
  assert.equal(complete.resultNonce, 'r6-15-result-nonce')

  return {
    bytes: raw.length,
    sha256: sha256(raw),
    lines: rows.length,
    stages: rows.map((row) => row.stage),
    jobId: expectedJobId,
    valid: true,
    sanitized: true,
  }
}