#!/usr/bin/env bash
set -euo pipefail

BASE_SHA=4b186ef4a15b279a742f13fb246256e1456d9f25
BASE_TREE=2f602376cef6743d4cce441114b9d6d59051f07f
RUME004_PATCH_SHA=a10e8777d14ae2e07d3ebee02a3d591d5fd285d32fbfe8d392e2186fc3d1b472
REJECTED_V2_HARNESS_SHA=95100654c0433311e6c66efdf82e113be18ff78146c17deceab63862ed2b744c
CORRECTED_HARNESS_SHA=ac97a8e4942551c349f5fc65e059129de4b9c98a09bc7ef11c030f82efa2d933
EXPECTED_SHA=${RUME006_SHA:?set RUME006_SHA}
EXPECTED_TREE=${RUME006_TREE:?set RUME006_TREE}
OUT=/tmp/rume006-evidence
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
trap 'rc=$?; printf "EXIT_RC=%s LAST=%s\n" "$rc" "$LAST"; if [[ -f "$OUT/correlation.jsonl" ]]; then echo --CORRELATION--; cat "$OUT/correlation.jsonl"; fi; if [[ $rc -ne 0 ]]; then tail -n 30 "$OUT/logs/$LAST.log" 2>/dev/null || true; fi' EXIT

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
[[ -z $(git status --porcelain=v1) ]]
echo "SOURCE_OK=$EXPECTED_SHA TREE=$EXPECTED_TREE"
echo "BASE=$BASE_SHA TREE=$BASE_TREE"
printf '%s  %s\n' "$RUME004_PATCH_SHA" scripts/rume006/rume004.patch | sha256sum -c -
printf '%s  %s\n' "$CORRECTED_HARNESS_SHA" packages/rume/test/rume006-harness.test.mjs | sha256sum -c -
echo "RUME004=$RUME004_PATCH_SHA"
echo "HARNESS=$CORRECTED_HARNESS_SHA"
node --check packages/rume/src/store.mjs
node --check packages/rume/src/server.mjs
node --check packages/rume/src/mcp.mjs
node --check packages/rume/test/delivery.test.mjs
node --check packages/rume/test/rume006-harness.test.mjs
node --check packages/rume/test/rume006-controls.test.mjs
node --check scripts/rume006/pack-evidence.mjs
echo SYNTAX_OK

run_stage npm-ci npm ci --no-audit --no-fund || exit $?
run_stage npm-test npm test || exit $?
run_stage rume006-frozen node --test packages/rume/test/rume006-harness.test.mjs || exit $?
run_stage npm-audit npm audit --omit=dev || exit $?
run_stage typecheck npm run typecheck || exit $?
run_stage build npm run build || exit $?
run_stage static python3 scripts/release/verify-static.py || exit $?
run_stage npm-pack node scripts/rume006/pack-evidence.mjs || exit $?
run_stage rume006-controls env RUME006_EVIDENCE_DIR="$OUT" node --test packages/rume/test/rume006-controls.test.mjs || exit $?

echo --EV--
cat "$OUT/stages.tsv"
for stage in npm-test rume006-frozen rume006-controls; do
  printf '%s ' "$stage"
  grep -E '^# (tests|suites|pass|fail|cancelled|skipped|todo) ' "$OUT/logs/$stage.log" | tr '\n' ' '
  echo
done
printf 'AUDIT '; tail -n 1 "$OUT/logs/npm-audit.log"
printf 'STATIC '; tail -n 1 "$OUT/logs/static.log"
grep -E '^(VER|STB|META) ' "$OUT/logs/npm-pack.log"
echo "EVIDENCE=$OUT"
echo --END--