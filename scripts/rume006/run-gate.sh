#!/usr/bin/env bash
set -euo pipefail

BASE_SHA=4b186ef4a15b279a742f13fb246256e1456d9f25
BASE_TREE=2f602376cef6743d4cce441114b9d6d59051f07f
RUME004_PATCH_SHA=a10e8777d14ae2e07d3ebee02a3d591d5fd285d32fbfe8d392e2186fc3d1b472
FROZEN_HARNESS_SHA=95100654c0433311e6c66efdf82e113be18ff78146c17deceab63862ed2b744c
EXPECTED_SHA=${RUME006_SHA:?set RUME006_SHA}
EXPECTED_TREE=${RUME006_TREE:?set RUME006_TREE}
EXPECTED_HARNESS=${RUME006_HARNESS_SHA:-95100654c0433311e6c66efdf82e113be18ff78146c17deceab63862ed2b744c}
EXPECTED_CONTROLS=${RUME006_CONTROLS_SHA:?set RUME006_CONTROLS_SHA}
EXPECTED_RUN_GATE=${RUME006_RUN_GATE_SHA:?set RUME006_RUN_GATE_SHA}
EXPECTED_CORRELATION_LIB=${RUME006_CORRELATION_LIB_SHA:?set RUME006_CORRELATION_LIB_SHA}
EXPECTED_VERIFY_CORRELATION=${RUME006_VERIFY_CORRELATION_SHA:?set RUME006_VERIFY_CORRELATION_SHA}
EXPECTED_EXTRACT_CORRELATION=${RUME006_EXTRACT_CORRELATION_SHA:?set RUME006_EXTRACT_CORRELATION_SHA}
OUT=/tmp/rume006-evidence
CORRELATION_OUT=${RUME006_CORRELATION_OUT:-/tmp/rume006-correlation-output}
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

# G0 is intentionally separate from package/behavior acceptance.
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
# Managed lanes use a shallow clone: parent history is not available there.
# Exact HEAD/tree plus the frozen manifest is the source identity boundary.
[[ -z $(git status --porcelain=v1) ]]
echo "SOURCE_OK=$EXPECTED_SHA TREE=$EXPECTED_TREE BASE=$BASE_SHA"
printf '%s  %s\n' "$FROZEN_HARNESS_SHA" packages/rume/test/rume006-harness.test.mjs | sha256sum -c --quiet -
printf '%s  %s\n' "$EXPECTED_HARNESS" packages/rume/test/rume006-harness.test.mjs | sha256sum -c --quiet -
printf '%s  %s\n' "$EXPECTED_CONTROLS" packages/rume/test/rume006-controls.test.mjs | sha256sum -c --quiet -
printf '%s  %s\n' "$EXPECTED_RUN_GATE" scripts/rume006/run-gate.sh | sha256sum -c --quiet -
printf '%s  %s\n' "$EXPECTED_CORRELATION_LIB" scripts/rume006/correlation-evidence.mjs | sha256sum -c --quiet -
printf '%s  %s\n' "$EXPECTED_VERIFY_CORRELATION" scripts/rume006/verify-correlation.mjs | sha256sum -c --quiet -
printf '%s  %s\n' "$EXPECTED_EXTRACT_CORRELATION" scripts/rume006/extract-correlation.mjs | sha256sum -c --quiet -
echo "FREEZE_HASHES_OK harness=$EXPECTED_HARNESS controls=$EXPECTED_CONTROLS run_gate=$EXPECTED_RUN_GATE"
node --check packages/rume/src/store.mjs
node --check packages/rume/src/server.mjs
node --check packages/rume/src/mcp.mjs
node --check packages/rume/test/delivery.test.mjs
node --check packages/rume/test/rume006-harness.test.mjs
node --check packages/rume/test/rume006-controls.test.mjs
node --check scripts/rume006/correlation-evidence.mjs
node --check scripts/rume006/verify-correlation.mjs
node --check scripts/rume006/extract-correlation.mjs
node --check scripts/rume006/pack-evidence.mjs
echo SYNTAX_OK

compact_totals() {
  awk '/^# (tests|suites|pass|fail|cancelled|skipped|todo) /{printf "%s=%s ",$2,$3} END{print ""}' "$1"
}

run_stage npm-ci npm ci --no-audit --no-fund || exit $?
run_stage npm-test npm test || exit $?
run_stage rume006-frozen node --test packages/rume/test/rume006-harness.test.mjs || exit $?
run_stage rume006-controls env RUME006_EVIDENCE_DIR="$OUT" RUME006_CORRELATION_OUT="$CORRELATION_OUT" node --test packages/rume/test/rume006-controls.test.mjs || exit $?

# The test process wrote correlation.jsonl. A separate Node process must
# validate it, copy it, and read both copies back before the gate continues.
node scripts/rume006/verify-correlation.mjs "$CORRELATION_OUT/correlation.jsonl" "$CORRELATION_OUT/correlation-readback.json" "$OUT/correlation.raw.jsonl" || exit $?
printf 'correlation-readback\t0\n' >>"$OUT/stages.tsv"
printf 'CORRELATION_READBACK '; cat "$CORRELATION_OUT/correlation-readback.json"
printf 'CORRELATION_RAW_SHA256 '
sha256sum "$CORRELATION_OUT/correlation.jsonl" | cut -d' ' -f1
printf 'CORRELATION_RAWCOPY_SHA256 '
sha256sum "$OUT/correlation.raw.jsonl" | cut -d' ' -f1

# Keep all compact gate evidence before the manager 2,500-char boundary.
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

# Marker lines are deliberately outside the JSONL byte stream. The extractor
# slices only the bytes between their terminating LFs, with no trim/split.
echo RUME006_CORRELATION_JSONL_BEGIN_V3_6C4E478C
cat "$CORRELATION_OUT/correlation.jsonl"
echo RUME006_CORRELATION_JSONL_END_V3_6C4E478C
echo "EVIDENCE=$OUT CORRELATION=$CORRELATION_OUT"
echo --END--