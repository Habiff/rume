import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(process.argv[2] || process.cwd())
const out = resolve(process.argv[3] || 'scripts/rume006/freeze-manifest-v3.json')
const files = [
  'package.json',
  'package-lock.json',
  'packages/rume/src/store.mjs',
  'packages/rume/src/server.mjs',
  'packages/rume/src/mcp.mjs',
  'packages/rume/test/delivery.test.mjs',
  'packages/rume/test/rume006-harness.test.mjs',
  'packages/rume/test/rume006-controls.test.mjs',
  'scripts/rume006/rume004.patch',
  'scripts/rume006/run-gate.sh',
  'scripts/rume006/emit-correlation.sh',
  'scripts/rume006/model-manager-boundary.mjs',
  'scripts/rume006/correlation-evidence.mjs',
  'scripts/rume006/verify-correlation.mjs',
  'scripts/rume006/extract-correlation.mjs',
  'scripts/rume006/selftest-correlation-extraction.mjs',
  'scripts/rume006/map-managed-job.mjs',
  'scripts/rume006/pack-evidence.mjs',
  'scripts/rume006/generate-manifest.mjs',
  'scripts/rume006/verify-manifest.mjs',
]
const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
const hashed = {}
for (const file of files) {
  // Hash the index bytes: this is what `git commit` preserves on Linux too.
  const bytes = execFileSync('git', ['-C', root, 'show', `:${file}`], { maxBuffer: 16 * 1024 * 1024 })
  hashed[file] = {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}
const manifest = {
  schema: 'rume006-successor-freeze/v1',
  status: 'HELD_PRE_ADMISSION_PROBE_REVIEW_REQUIRED',
  createdAt: '2026-12-27T00:00:00-06:00',
  repository: 'gitea-ohio:Habiff/rume.git',
  branch: 'feat/rume006-successor-20261227',
  selfHash: 'excluded-use-RUME006_MANIFEST_SHA',
  candidate: {
    commit: null,
    tree: null,
    note: 'The final commit/tree is recorded in the external receipt because a commit cannot contain its own SHA.',
  },
  parent: {
    commit: '87b7aae4065d47b6f0124959eb9eab789f2c8a6f',
    tree: 'e5fdb81743853c02c021aae2f1351997226e1e3c',
    receipt: 'E:/agent-sync/reports/rume-rume006-20261227/PROBE-A348CC7-EXACT-REVIEW.md',
  },
  sourceBase: {
    commit: '1d9697583273cdb8d34f3f854482ec12a32fcd08',
    tree: '2181ce3c207d9bb8d9eea62ac71223db7d0f3980',
    receipt: 'E:/agent-sync/reports/rume-rume006-20261227/rume006-v2-admission/source-verification.json',
  },
  helperLineage: {
    commit: '87b7aae4065d47b6f0124959eb9eab789f2c8a6f',
    tree: 'e5fdb81743853c02c021aae2f1351997226e1e3c',
    parent: '1d9697583273cdb8d34f3f854482ec12a32fcd08',
  },
  base: {
    commit: '4b186ef4a15b279a742f13fb246256e1456d9f25',
    tree: '2f602376cef6743d4cce441114b9d6d59051f07f',
    rollback: '3a1f537fb1a00fc554cd3c1d97d5c59658feb929',
    rollbackTree: '276040ee9075f271e7c8f38a0084bdd80cfd215e',
  },
  packaging: {
    requireClean: true,
    packageLockSha256: hashed['package-lock.json'].sha256,
    rume004PatchSha256: hashed['scripts/rume006/rume004.patch'].sha256,
  },
  controls: {
    whoami: 'payload.agent.name',
    duplicateChannelStatus: 409,
    agentDeliveryLimitForwarded: true,
    agentDeliveryWindowForwarded: true,
    emptyInboxAbort: 'key-bound bystander with empty inbox; AbortError asserted; rover delivery stays queued',
  },
  sourceIdentity: {
    shallowCloneSafe: true,
    executableParentLookup: false,
    phases: ['pre-install', 'post-install'],
    exactHeadTreeCleanAndPackageLock: true,
  },
  correlationContract: {
    beginMarker: 'RUME006_CORRELATION_JSONL_BEGIN_V3_6C4E478C',
    endMarker: 'RUME006_CORRELATION_JSONL_END_V3_6C4E478C',
    producer: 'rume006-controls.test.mjs writes sanitized correlation.jsonl',
    independentReadback: 'verify-correlation.mjs runs as a separate post-test process and copies/readbacks bytes',
    managerLog: 'complete unique-marker JSONL is emitted immediately after readback, before later stage logs',
    managerLogLimitChars: 2500,
    extraction: 'extract-correlation.mjs byte-slices unique LF markers and validates length/SHA against readback',
    syntheticRunId: 'synthetic-rume006-job-0001',
    managedMapping: 'map-managed-job.mjs binds actual job/command/lane/source to identical raw/extraction/readback hashes',
    requiredFields: [
      'jobId',
      'questionNonce',
      'resultNonce',
      'questionId',
      'threadId',
      'deliveryIds',
      'resultMessageId',
      'wakeEventIds',
      'stage',
      'observedAt',
    ],
    stages: ['EVENT_ACK', 'RESULT_COMPLETE'],
    syntheticOnly: true,
    liveProvider: false,
    realRemoteEndpoint: false,
    realModelCalls: false,
  },
  negativeControls: [
    'missing END marker rejected',
    'duplicate BEGIN marker rejected',
    'stale readback SHA-256 rejected',
    'altered payload bytes rejected',
  ],
  admission: {
    held: true,
    noNewJob: true,
    noReplayOrCancel: true,
    commandLimitChars: 4000,
    timeoutSeconds: 600,
    killAfterSeconds: 15,
    gates: [
      'private Gitea publication and mirror match',
      'offline extraction and manifest proof',
      'Probe accepts exact commit/tree',
      'fresh capacity 0/0/0 with no overlap',
      'Mofongo authorizes one bounded managed job',
    ],
  },
  runtimeStatus: 'NOT TESTED',
  files: hashed,
}
const text = JSON.stringify(manifest, null, 2) + '\n'
writeFileSync(out, text, 'utf8')
console.log(JSON.stringify({ out, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex'), files: files.length }))
