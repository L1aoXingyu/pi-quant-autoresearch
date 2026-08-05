#!/usr/bin/env bash
# Generic quant measure stub — replace the body with your protocol.
# Contract:
#   - exit 0 on success
#   - print one or more lines: METRIC name=number
#   - primary metric name must match qauto_init
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CAND="${QAUTO_CANDIDATE:-$ROOT/.qauto/candidate.yaml}"
RUN_ID="${QAUTO_RUN_ID:-$(date +%Y%m%dT%H%M%S)-$$}"
OUT_ROOT="${QAUTO_OUT_ROOT:-$ROOT/runs}"
SAVE_DIR="${OUT_ROOT}/${RUN_ID}"

echo "qauto measure root=$ROOT candidate=$CAND save_dir=$SAVE_DIR"

if [[ ! -f "$CAND" ]]; then
  echo "missing candidate: $CAND" >&2
  echo "METRIC quant_ok=0"
  exit 1
fi

# Refuse to report fake wins until a real protocol is wired.
# Set QAUTO_ALLOW_STUB=1 only for dry-run wiring tests.
if [[ "${QAUTO_ALLOW_STUB:-0}" != "1" ]]; then
  echo "measure.sh stub not implemented — wire quant+eval, then remove this guard" >&2
  echo "METRIC quant_ok=0"
  exit 1
fi

echo "METRIC pooled_kld=1.0"
echo "METRIC quant_ok=1"
echo "QAUTO_MEASURE_DONE run_id=$RUN_ID"
