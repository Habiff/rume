#!/usr/bin/env bash
set -euo pipefail

BASE_SHA=4b186ef4a15b279a742f13fb246256e1456d9f25
BASE_TREE=2f602376cef6743d4cce441114b9d6d59051f07f
RUME004_PATCH_SHA=a10e8777d14ae2e07d3ebee02a3d591d5fd285d32fbfe8d392e2186fc3d1b472
EXPECTED_SHA=${RUME006_SHA:?set RUME006_SHA}
EXPECTED_TREE=${RUME006_TREE:?set RUME006_TREE}
EXPECTED_MANIFEST=${RUME006_MANIFEST_SHA:?set RUME006_MANIFEST_SHA}
SYNTHETIC_RUN_ID=${RUME006_HARNESS_JOB_ID:-synthetic-rume006-job-0001}
OUT=/tmp/rume006-evidence
CORRELATION_OUT=${RUME006_CORRELATION_OUT:-/tmp/rume006-correlation-output}
MANAGER_LOG_LIMIT=${RUME006_MANAGER_LOG_LIMIT:-2500}
mkdir -p "$OUT/logs" "$CORRELATION_OUT"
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
trap 'rc=$?; printf "EXIT_RC=%s LAST=%s\n" "$rc" "$LAST"; if [[ $rc -ne 0 ]]; then tail -n 30 "$OUT/logs/$LAST.log" 2>/dev/null || true; fi' EXIT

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
  printf 'STAGE_OK=%s RC=0\n' "$name"
}

source_identity() {
  local phase=$1
  env \
    RUME006_SHA="$EXPECTED_SHA" \
    RUME006_TREE="$EXPECTED_TREE" \
    RUME006_MANIFEST_SHA="$EXPECTED_MANIFEST" \
    node scripts/rume006/verify-manifest.mjs scripts/rume006/freeze-manifest-v3.json "$phase"
}

emit_correlation() {
  printf 'CORRELATION_READBACK '
  cat "$CORRELATION_OUT/correlation-readback.json"
  printf 'CORRELATION_RAW_SHA256 '
  sha256sum "$CORRELATION_OUT/correlation.jsonl" | cut -d' ' -f1
  printf 'CORRELATION_RAWCOPY_SHA256 '
  sha256sum "$OUT/correlation.raw.jsonl" | cut -d' ' -f1
  # Emit the complete marked JSONL before later stage output so manager-log
  # truncation cannot remove the END marker or any JSONL byte.
  echo RUME006_CORRELATION_JSONL_BEGIN_V3_6C4E478C
  cat "$CORRELATION_OUT/correlation.jsonl"
  echo RUME006_CORRELATION_JSONL_END_V3_6C4E478C
  printf 'CORRELATION_SYNTHETIC_RUN_ID=%s\n' "$SYNTHETIC_RUN_ID"
  printf 'CORRELATION_MANAGER_LIMIT=%s\n' "$MANAGER_LOG_LIMIT"
}

# G0 is intentionally separate from behavior and package acceptance.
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

# The managed lane uses a shallow clone. Exact HEAD/tree plus the frozen
# manifest is the source identity boundary; no parent-history lookup is used.
source_identity pre-install
node --check packages/rume/src/store.mjs
node --check packages/rume/src/server.mjs
node --check packages/rume/src/mcp.mjs
node --check packages/rume/test/delivery.test.mjs
node --check packages/rume/test/rume006-harness.test.mjs
node --check packages/rume/test/rume006-controls.test.mjs
node --check scripts/rume006/correlation-evidence.mjs
node --check scripts/rume006/verify-correlation.mjs
node --check scripts/rume006/extract-correlation.mjs
node --check scripts/rume006/selftest-correlation-extraction.mjs
node --check scripts/rume006/map-managed-job.mjs
node --check scripts/rume006/verify-manifest.mjs
node --check scripts/rume006/pack-evidence.mjs
echo SYNTAX_OK

compact_totals() {
  awk '/^# (tests|suites|pass|fail|cancelled|skipped|todo) /{printf "%s=%s ",$2,$3} END{print ""}' "$1"
}

run_stage npm-ci npm ci --no-audit --no-fund || exit $?
source_identity post-install
run_stage npm-test npm test || exit $?
run_stage rume006-frozen node --test packages/rume/test/rume006-harness.test.mjs || exit $?
run_stage rume006-controls env RUME006_EVIDENCE_DIR="$OUT" RUME006_CORRELATION_OUT="$CORRELATION_OUT" RUME006_HARNESS_JOB_ID="$SYNTHETIC_RUN_ID" node --test packages/rume/test/rume006-controls.test.mjs || exit $?

# Independent post-test readback, then complete marked JSONL early enough to
# survive the manager's 2,500-character boundary.
node scripts/rume006/verify-correlation.mjs "$CORRELATION_OUT/correlation.jsonl" "$CORRELATION_OUT/correlation-readback.json" "$OUT/correlation.raw.jsonl" || exit $?
printf 'correlation-readback\t0\n' >>"$OUT/stages.tsv"
emit_correlation

run_stage npm-audit npm audit --omit=dev || exit $?
run_stage typecheck npm run typecheck || exit $?
run_stage build npm run build || exit $?
run_stage static python3 scripts/release/verify-static.py || exit $?
run_stage npm-pack node scripts/rume006/pack-evidence.mjs || exit $?
echo --EV--
cat "$OUT/stages.tsv"
printf 'BASELINE '; compact_totals "$OUT/logs/npm-test.log"
printf 'FROZEN '; compact_totals "$OUT/logs/rume006-frozen.log"
printf 'CONTROLS '; compact_totals "$OUT/logs/rume006-controls.log"
printf 'AUDIT '; tail -n 1 "$OUT/logs/npm-audit.log"
printf 'STATIC '; tail -n 1 "$OUT/logs/static.log"
grep -E '^(VER|STB|META) ' "$OUT/logs/npm-pack.log"
echo "EVIDENCE=$OUT CORRELATION=$CORRELATION_OUT"
echo --END--
