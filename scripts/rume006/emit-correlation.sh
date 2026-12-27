#!/usr/bin/env bash
set -euo pipefail

CORRELATION_OUT=${1:?correlation output directory}
OUT=${2:?evidence directory}
SYNTHETIC_RUN_ID=${3:?synthetic run id}
MANAGER_LOG_LIMIT=${4:-2500}

# The manager log is capped at 2,500 characters. Emit only the complete
# marker-delimited payload here; verbose readback stays in evidence files.
echo RUME006_CORRELATION_JSONL_BEGIN_V3_6C4E478C
cat "$CORRELATION_OUT/correlation.jsonl"
echo RUME006_CORRELATION_JSONL_END_V3_6C4E478C
printf 'CORRELATION_RUN_ID=%s\n' "$SYNTHETIC_RUN_ID"
printf 'CORRELATION_LIMIT=%s\n' "$MANAGER_LOG_LIMIT"
printf 'CORRELATION_READBACK '
node -e "const fs=require('node:fs');const p=process.argv[1];const j=JSON.parse(fs.readFileSync(p,'utf8'));process.stdout.write(JSON.stringify(j))" "$CORRELATION_OUT/correlation-readback.json"
printf '\nCORRELATION_RAW_SHA256 '
sha256sum "$CORRELATION_OUT/correlation.jsonl" | cut -d' ' -f1
printf 'CORRELATION_RAWCOPY_SHA256 '
sha256sum "$OUT/correlation.raw.jsonl" | cut -d' ' -f1