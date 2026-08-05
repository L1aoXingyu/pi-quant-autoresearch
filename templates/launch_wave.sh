#!/usr/bin/env bash
# Mode-B wave launcher template. Copy to debug/<exp>/protocol/launch_wave.sh
# Usage: bash protocol/launch_wave.sh <wave> <jobs_file>
# jobs_file lines: <gpu_id> <slug> [optional_candidate_yaml]
set -euo pipefail
EXP="$(cd "$(dirname "$0")/.." && pwd)"
WAVE="${1:?wave name}"
JOBS_FILE="${2:?jobs file}"
mkdir -p "$EXP/logs" "$EXP/runs"
mapfile -t LINES < <(grep -vE '^\s*(#|$)' "$JOBS_FILE")
: >"$EXP/logs/${WAVE}.jobs"
for line in "${LINES[@]}"; do
  # shellcheck disable=SC2086
  set -- $line
  gpu=$1; slug=$2
  run_id="${WAVE}-${slug}"
  cand="${3:-$EXP/candidates/${slug}.yaml}"
  [[ -f "$cand" ]] || { echo "missing $cand" >&2; exit 1; }
  log="$EXP/logs/${run_id}.log"
  : >"$log"
  echo "$gpu $slug" >>"$EXP/logs/${WAVE}.jobs"
  nohup env CUDA_VISIBLE_DEVICES="$gpu" QAUTO_RUN_ID="$run_id" \
    QAUTO_CANDIDATE="$cand" QAUTO_OUT_ROOT="$EXP/runs" \
    bash -lc "cd '$EXP' && bash .qauto/measure.sh" >"$log" 2>&1 &
  echo $! >"$EXP/logs/${run_id}.pid"
  echo "launched gpu=$gpu slug=$slug pid=$!"
done
