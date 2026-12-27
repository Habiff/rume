#!/usr/bin/env bash
set -uo pipefail

# Preserve the complete manager log for independent in-lane and post-job
# extraction. The core emits unique LF-delimited markers around the JSONL.
OUT=${RUME006_EVIDENCE_DIR:-/tmp/rume006-evidence}
mkdir -p "$OUT"
MANAGER_LOG="$OUT/manager-log.preserved.txt"

set +e
bash scripts/rume006/run-gate-core.sh 2>&1 | tee "$MANAGER_LOG"
core_rc=${PIPESTATUS[0]}
set -e

if [[ $core_rc -ne 0 ]]; then
  printf 'MANAGER_LOG=%s\n' "$MANAGER_LOG"
  exit "$core_rc"
fi

# In-lane independent readback of the exact bytes that survived in the
# manager log. Post-job extraction runs the same committed helper again.
set +e
node scripts/rume006/extract-correlation.mjs "$MANAGER_LOG" "$OUT/in-lane-extraction" 2>&1 | tee "$OUT/in-lane-extraction.log"
extract_rc=${PIPESTATUS[0]}
set -e
printf 'CORRELATION_IN_LANE_EXTRACTION_RC=%s\n' "$extract_rc"
printf 'MANAGER_LOG=%s\n' "$MANAGER_LOG"
printf 'MANAGER_LOG_SHA256 '
sha256sum "$MANAGER_LOG" | cut -d' ' -f1
printf 'MANAGER_LOG_BYTES '
wc -c <"$MANAGER_LOG" | tr -d ' '
printf 'MANAGER_LOG_SHA256 '
sha256sum "$MANAGER_LOG" | cut -d' ' -f1
exit "$extract_rc"
