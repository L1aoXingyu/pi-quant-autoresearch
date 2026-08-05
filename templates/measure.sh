#!/usr/bin/env bash
# Generic quant measure stub — replace the body with your protocol.
# Contract:
#   - exit 0 on success
#   - print one or more lines: METRIC name=number
#   - primary metric name must match qauto_init
# Mode-B env (conventions, not qauto builtins):
#   QAUTO_CANDIDATE  path to candidate YAML
#   QAUTO_RUN_ID     unique slug → artifacts under $QAUTO_OUT_ROOT/$QAUTO_RUN_ID
#   QAUTO_OUT_ROOT   default $ROOT/runs
#   CUDA_VISIBLE_DEVICES  pin one (or few) GPUs per job
# After success, export QAUTO_ARTIFACT_DIR and run checks.sh if present (wave path
# does not get checks from qauto_run).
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

mkdir -p "$SAVE_DIR"
cp -f "$CAND" "$SAVE_DIR/candidate.yaml" 2>/dev/null || true

# Refuse to report fake wins until a real protocol is wired.
# Set QAUTO_ALLOW_STUB=1 only for dry-run wiring tests.
if [[ "${QAUTO_ALLOW_STUB:-0}" != "1" ]]; then
  echo "measure.sh stub not implemented — wire quant+eval, then remove this guard" >&2
  echo "METRIC quant_ok=0"
  exit 1
fi

# IMPORTANT: if quant uses DEBUG=1, force DEBUG=0 before any external KLD/eval that
# honors DEBUG (crossingbits run_kld_eval collapses n_samples→1 when DEBUG>0).

echo "METRIC pooled_kld=1.0"
echo "METRIC quant_ok=1"
export QAUTO_ARTIFACT_DIR="$SAVE_DIR"
echo "QAUTO_MEASURE_DONE run_id=$RUN_ID"
echo "QAUTO_ARTIFACT_DIR=$SAVE_DIR"

if [[ -x "$ROOT/.qauto/checks.sh" ]]; then
  bash "$ROOT/.qauto/checks.sh" || {
    echo "METRIC quant_ok=0"
    exit 1
  }
fi
