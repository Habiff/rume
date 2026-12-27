#!/usr/bin/env bash
set -euo pipefail

CORRELATION_OUT=${1:?correlation output directory}
OUT=${2:?evidence directory}
SYNTHETIC_RUN_ID=${3:?synthetic run id}
MANAGER_LOG_LIMIT=${4:-2500}

printf 'CORRELATION_READBACK '
cat "$CORRELATION_OUT/correlation-readback.json"
printf 'CORRELATION_RAW_SHA256 '
sha256sum "$CORRELATION_OUT/correlation.jsonl" | cut -d' ' -f1
printf 'CORRELATION_RAWCOPY_SHA256 '
sha256sum "$OUT/correlation.raw.jsonl" | cut -d' ' -f1
# Emit the complete marker-delimited JSONL before later stage output so the
# manager's 2,500-character boundary cannot remove any payload byte.
echo RUME006_CORRELATION_JSONL_BEGIN_V3_6C4E478C
cat "$CORRELATION_OUT/correlation.jsonl"
echo RUME006_CORRELATION_JSONL_END_V3_6C4E478C
printf 'CORRELATION_SYNTHETIC_RUN_ID=%s\n' "$SYNTHETIC_RUN_ID"
printf 'CORRELATION_MANAGER_LIMIT=%s\n' "$MANAGER_LOG_LIMIT"
