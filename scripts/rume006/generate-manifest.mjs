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
  'packages/rume/src/cli.mjs',
  'packages/rume/test/bridge.test.mjs',
  'packages/rume/test/delivery.test.mjs',
  'packages/rume/test/server.test.mjs',
  'packages/rume/test/rume006-harness.test.mjs',
  'packages/rume/test/rume006-controls.test.mjs',
  'docs/architecture.md',
  'docs/usage.md',
  'scripts/rume006/rume004.patch',
  'scripts/rume006/run-gate.sh',
  'scripts/rume006/run-gate-core.sh',
  'scripts/rume006/manager-job-binding.json',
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
  'scripts/rume006/verify-manager-chain.mjs',
]
const git = (args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
const hashed = {}
for (const file of files) {
  // Hash the index bytes: this is what the commit preserves on Linux too.
  const bytes = execFileSync('git', ['-C', root, 'show', `:${file}`], { maxBuffer: 16 * 1024 * 1024 })
  hashed[file] = {
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}
const final5 = {
  commit: 'cdb5b8748297bc6a11ecda8dfe445c12cca62bee',
  tree: '7d48fe691bdf00592c056c6333494530fd99c987',
  receipt: 'E:/agent-sync/reports/rume-rume004-20261227/FINAL-REPORT.md',
  preservedBlobs: {
    'packages/rume/test/delivery.test.mjs': '00cac247115620ca2d828680156a32bbe96ed0c409c4351cced5cb58940b6da2',
    'packages/rume/test/bridge.test.mjs': 'c12d0db5506db093551ad1b0b0ed60a2e63a8a41a1b960ff2d9795ecd90eacae',
    'packages/rume/test/server.test.mjs': '7f4b44d5bcc7428b6e05881545b82b60943f044d297b90a043fddb748971dc32',
    'packages/rume/src/cli.mjs': 'f2d00922839cfccf8276bf7eacf2bba08da18c921b04989ee38f0f356b5fac0c',
    'docs/architecture.md': '33964d5722eecd3b950777f23ba5870d886ec842fdfad70a70e11e52860988a5',
    'docs/usage.md': '9fd8b04ed7169ad9849615c52cbe064978bdf5bae7f229606cbad79ef9f61e9b',
  },
  mergeDeltas: {
    'packages/rume/src/server.mjs': {
      fromSha256: '644ba62a444aa4abe31a91ae6395753c323197ddbbc8939749f078c29594461e',
      toSha256: hashed['packages/rume/src/server.mjs'].sha256,
      reason: 'RUME-006 requires effective agentDeliveryLimit and agentDeliveryWindowMs forwarding.',
    },
    'packages/rume/src/mcp.mjs': {
      fromSha256: '1b2cf253ee5cbbc803540c436788aeadf2e679ded8d8571f17317bf0ed39ca0d',
      toSha256: hashed['packages/rume/src/mcp.mjs'].sha256,
      reason: 'Zero-delivery blocked sends report no delivery; queued wording is reserved for actual deliveries.',
    },
    'packages/rume/src/store.mjs': {
      fromSha256: '05184574337c7cfac537bdad4471b7f2043c154e9656baffef0039bf9bccdff3',
      toSha256: hashed['packages/rume/src/store.mjs'].sha256,
      reason: 'Only actual queued deliveries produce NOT_WAKEABLE/live-inbox; pair/rate-limit blocked recipients produce no warning or delivery.',
    },
  },
}
const manifest = {
  schema: 'rume006-successor-freeze/v1',
  status: 'HELD_PRE_ADMISSION_PROBE_REVIEW_REQUIRED',
  createdAt: '2026-12-27T00:00:00-06:00',
  repository: 'gitea-ohio:Habiff/rume.git',
  branch: 'feat/rume006-final-consolidated-20261227',
  selfHash: 'excluded-use-RUME006_MANIFEST_SHA',
  candidate: {
    commit: null,
    tree: null,
    predecessor: {
      commit: 'df0dfb124e9a4fd6487f9589d7d145bdcfbbec0e',
      tree: 'd0c00802209407854c78bc6bfbc677b933762ba8',
      manifestSha256: '8d6e013c3e3d15f3ea4f572a37c7972dce7cad9e4386822793b8abd28696e841',
    },
    note: 'The final commit/tree is recorded in the external exact-successor receipt because a commit cannot contain its own SHA. The predecessor is exact and was private-Gitea published before this correction.',
  },
  parent: final5,
  sourceBase: final5,
  consolidatedMerge: {
    commit: '17646e67a5047b0008acbd1e58576faba61aba5c',
    tree: 'af34b1b9db8377fee3828a4dbe9c3b4b65ba6af6',
    firstParent: 'cdb5b8748297bc6a11ecda8dfe445c12cca62bee',
    secondParent: '2c2aebb6b8dbf59bfac25d2ba8fdb10cea12c265',
  },
  mergeSecondParent: {
    commit: '2c2aebb6b8dbf59bfac25d2ba8fdb10cea12c265',
    tree: '8e03c5fd8ac9c4e322ed2f6b80107502a58702db',
  },
  helperLineage: {
    commit: '2c2aebb6b8dbf59bfac25d2ba8fdb10cea12c265',
    tree: '8e03c5fd8ac9c4e322ed2f6b80107502a58702db',
    parent: '4f0bbc520cf4b103bda6cc4680e5e5a32e729718',
    helperAncestor: '87b7aae4065d47b6f0124959eb9eab789f2c8a6f',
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
    emptyInboxAbort: 'key-bound bystander with empty inbox; AbortError and numeric code 20 asserted; worker delivery stays queued',
    blockedSendSemantics: 'pair/rate-limit blocked with zero deliveries: blocked[] populated, notWakeable=[], no fallback key; note says no agent delivery',
  },
  sourceIdentity: {
    shallowCloneSafe: true,
    executableParentLookup: false,
    phases: ['pre-install', 'post-install', 'offline'],
    exactHeadTreeCleanAndPackageLock: true,
    final5SourceDeltaPresent: true,
    final5PreservedBlobs: true,
    controlledMergeDeltas: true,
    consolidatedMergeAncestor: '17646e67a5047b0008acbd1e58576faba61aba5c',
    portableOffline: 'exact HEAD/tree/manifest/blob hashes; no historical object reads',
    fullHistoryAncestry: 'proven separately from the runtime verifier in the external exact-successor receipt',
    optionalFullHistoryPhase: null,
    consolidateIntoOneCommit: true,
    movingHelperFragments: false,
    supersededManifest: {
      path: 'scripts/rume006/freeze-manifest-v2.json',
      status: 'REMOVED_FROM_FINAL_SUCCESSOR',
      actualPredecessor: 'df0dfb124e9a4fd6487f9589d7d145bdcfbbec0e',
    },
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
    runIdOverride: {
      env: 'RUME006_HARNESS_JOB_ID',
      controls: 'writes runId into both rows',
      verifyCorrelation: 'passes expected job ID into validateCorrelationBytes',
      extractor: 'passes expected job ID into validateCorrelationBytes and checks in-lane readback.job',
      selftest: 'writes and passes the override to extractor',
      mapper: 'maps manager job to the same override',
      defaultAndCustomProof: true,
    },
    managedMapping: 'map-managed-job.mjs re-extracts from the preserved manager log and binds actual job/command/lane/source to identical raw/extraction/readback hashes',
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
    'self-consistent forged manager-log chain rejected by re-extraction',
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
      'exact final5 source composition and conflict receipt',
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
