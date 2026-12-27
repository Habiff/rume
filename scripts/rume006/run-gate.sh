#!/usr/bin/env bash
set -euo pipefail

EXPECTED_SHA=${RUME006_EXPECT_SHA:?set RUME006_EXPECT_SHA}
EXPECTED_TREE=${RUME006_EXPECT_TREE:?set RUME006_EXPECT_TREE}
BASE_SHA=f86010e46b03b4bb99418de06e4cdab850269cd9
BASE_TREE=5f46dcb8c189e4f6ba0081c61b3549367ddb2836
OUT=${RUME006_EVIDENCE_DIR:-/tmp/rume006-jsonl-evidence}
RUN_ID=${RUME006_CORRELATION_RUN_ID:-synthetic-rume006-run-0001}
mkdir -p "$OUT/logs"
: >"$OUT/stages.tsv"
LAST=init
CURRENT_PID=

stop_children() {
  trap - TERM INT
  if [[ -n "${CURRENT_PID:-}" ]]; then
    kill -TERM -- "-$CURRENT_PID" 2>/dev/null || kill -TERM "$CURRENT_PID" 2>/dev/null || true
  fi
  exit 143
}
trap stop_children TERM INT
trap 'rc=$?; printf "EXIT_RC=%s LAST=%s EVIDENCE=%s\n" "$rc" "$LAST" "$OUT"; if [[ $rc -ne 0 ]]; then tail -n 20 "$OUT/logs/$LAST.log" 2>/dev/null || true; fi' EXIT

run_stage() {
  local name=$1
  shift
  LAST=$name
  set -m
  "$@" >"$OUT/logs/$name.log" 2>&1 &
  CURRENT_PID=$!
  set +e
  wait "$CURRENT_PID"
  local rc=$?
  set +m
  CURRENT_PID=
  printf '%s\t%s\n' "$name" "$rc" >>"$OUT/stages.tsv"
  if [[ $rc -ne 0 ]]; then
    printf 'STAGE_FAILED=%s RC=%s\n' "$name" "$rc"
    return "$rc"
  fi
}

# G0 is deliberately separate from RUME-006 behavior/package acceptance.
echo G0_NOOP_STOP_DRAIN_BEGIN
sleep 300 &
g0pid=$!
kill -TERM "$g0pid" 2>/dev/null || true
set +e
wait "$g0pid" 2>/dev/null
g0rc=$?
set -e
if kill -0 "$g0pid" 2>/dev/null; then
  echo G0_NOOP_STOP_DRAIN=FAIL
  exit 90
fi
echo "G0_NOOP_STOP_DRAIN=OK wait_rc=$g0rc"

[[ $(git rev-parse HEAD) == "$EXPECTED_SHA" ]]
[[ $(git rev-parse 'HEAD^{tree}') == "$EXPECTED_TREE" ]]
[[ $(git rev-parse 'HEAD^') == "$BASE_SHA" ]]
[[ $(git rev-parse "${BASE_SHA}^{tree}") == "$BASE_TREE" ]]
[[ -z $(git status --porcelain=v1) ]]
echo "SOURCE_OK=$EXPECTED_SHA TREE=$EXPECTED_TREE BASE=$BASE_SHA"
for file in \
  packages/rume/src/mcp.mjs \
  packages/rume/src/server.mjs \
  packages/rume/src/store.mjs \
  packages/rume/test/delivery.test.mjs \
  packages/rume/test/rume006-harness.test.mjs; do
  node --check "$file"
done
echo SYNTAX_OK
sha256sum packages/rume/test/rume006-harness.test.mjs scripts/rume006/run-gate.sh packages/rume/src/mcp.mjs packages/rume/src/server.mjs packages/rume/src/store.mjs | awk '{printf "%s=%s\n", $2, $1}'

run_stage npm-ci npm ci --no-audit --no-fund || exit $?
run_stage npm-test npm test || exit $?
run_stage rume006-jsonl env RUME006_CORRELATION_RUN_ID="$RUN_ID" RUME006_CORRELATION_PATH="$OUT/correlation.jsonl" node --test packages/rume/test/rume006-harness.test.mjs || exit $?
LAST=correlation-readback
set +e
node --input-type=module - "$OUT/correlation.jsonl" "$RUN_ID" >"$OUT/logs/correlation-readback.log" 2>&1 <<'NODE'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
const [file, expectedRun] = process.argv.slice(2)
const required = [
  'jobId', 'questionNonce', 'resultNonce', 'questionId', 'threadId',
  'deliveryIds', 'resultMessageId', 'wakeEventIds', 'stage', 'observedAt',
]
const text = readFileSync(file, 'utf8')
assert.ok(text.endsWith('\n'))
const rows = text.trimEnd().split('\n').map((line) => JSON.parse(line))
assert.equal(rows.length, 2)
assert.deepEqual(rows.map((row) => row.stage).sort(), ['EVENT_ACK', 'RESULT_COMPLETE'])
for (const row of rows) {
  for (const field of required) assert.ok(Object.hasOwn(row, field), `missing ${field}`)
  assert.equal(row.jobId, expectedRun)
  for (const field of ['questionNonce', 'questionId', 'threadId']) {
    assert.equal(typeof row[field], 'string')
    assert.ok(row[field].length > 0)
  }
  for (const field of ['deliveryIds', 'wakeEventIds']) assert.ok(Array.isArray(row[field]))
  assert.equal(row.resultNonce === null || typeof row.resultNonce === 'string', true)
  assert.equal(row.resultMessageId === null || typeof row.resultMessageId === 'string', true)
  assert.ok(!Number.isNaN(Date.parse(row.observedAt)))
  const serialized = JSON.stringify(row)
  assert.equal(serialized.includes('synthetic-token'), false)
  assert.equal(serialized.includes('agent-rume006-shared'), false)
}
const ack = rows.find((row) => row.stage === 'EVENT_ACK')
const done = rows.find((row) => row.stage === 'RESULT_COMPLETE')
assert.equal(ack.resultNonce, null)
assert.equal(ack.resultMessageId, null)
assert.equal(typeof done.resultNonce, 'string')
assert.equal(typeof done.resultMessageId, 'string')
assert.equal(typeof done.questionId, 'string')
assert.equal(typeof done.threadId, 'string')
assert.ok(done.deliveryIds.length > 0)
const bytes = statSync(file).size
const sha256 = createHash('sha256').update(text).digest('hex')
console.log(`CORRELATION_READBACK_BEGIN RUN_ID=${expectedRun} BYTES=${bytes} SHA256=${sha256}`)
process.stdout.write(text)
console.log('CORRELATION_READBACK_END')
NODE
rc=$?
set -e
printf '%s\t%s\n' correlation-readback "$rc" >>"$OUT/stages.tsv"
if [[ $rc -ne 0 ]]; then
  cat "$OUT/logs/correlation-readback.log"
  exit "$rc"
fi
printf 'BASELINE '; grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo) ' "$OUT/logs/npm-test.log" | tr '\n' ' '; echo
printf 'RUME006 '; grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo) ' "$OUT/logs/rume006-jsonl.log" | tr '\n' ' '; echo
cat "$OUT/logs/correlation-readback.log"
CORR_BYTES=$(stat -c %s "$OUT/correlation.jsonl")
CORR_SHA=$(sha256sum "$OUT/correlation.jsonl" | awk '{print $1}')
echo "CORRELATION_READBACK_OK=1 ARTIFACT=$OUT/correlation.jsonl BYTES=$CORR_BYTES SHA256=$CORR_SHA"

run_stage npm-audit npm audit --omit=dev || exit $?
run_stage typecheck npm run typecheck || exit $?
run_stage build npm run build || exit $?
run_stage static python3 scripts/release/verify-static.py || exit $?
LAST=npm-pack
set +e
RUME006_EVIDENCE_DIR="$OUT" node --input-type=module - >"$OUT/logs/npm-pack.log" 2>&1 <<'NODE'
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
const out = process.env.RUME006_EVIDENCE_DIR || '/tmp/rume006-jsonl-evidence'
const common = await import(pathToFileURL(resolve('scripts/packaging/common.mjs')).href)
const result = await common.packNpmPackage(`${out}/package`, { requireClean: false })
for (const [key, file] of [['VER', result.versioned], ['STB', result.stable]]) {
  const bytes = statSync(file).size
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex')
  console.log(`${key}=${file} BYTES=${bytes} SHA256=${sha}`)
}
const m = result.metadata
console.log(`META clean=${m.clean} dirty=${m.dirty} sha=${m.commit} tree=${m.tree} version=${m.version} versionMatches=${m.versionMatches}`)
NODE
rc=$?
set -e
printf '%s\t%s\n' npm-pack "$rc" >>"$OUT/stages.tsv"
if [[ $rc -ne 0 ]]; then
  cat "$OUT/logs/npm-pack.log"
  exit "$rc"
fi
grep -E '^(VER|STB|META) ' "$OUT/logs/npm-pack.log"
printf 'AUDIT='; tail -n 1 "$OUT/logs/npm-audit.log"
printf 'STATIC='; tail -n 1 "$OUT/logs/static.log"
printf 'STAGES '; tr '\n' ' ' <"$OUT/stages.tsv"; echo
echo "EVIDENCE=$OUT"
echo --END--
