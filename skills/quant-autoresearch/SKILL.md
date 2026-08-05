---
name: quant-autoresearch
description: Set up and run a quantization-focused autonomous experiment loop (qauto). Use when asked to "quant autoresearch", "optimize quantization in a loop", "qauto", or "search quant recipes/knobs with keep-or-discard".
---

# Quant Autoresearch (`qauto`)

Autonomous loop for **quantization quality** experiments in crossingbits:

```text
edit candidate → qauto_run(measure) → gates/checks → qauto_log → keep|discard → repeat
```

This is **not** a WC-vs-CV fairness harness and not tied to one dtype. It is infrastructure + playbook for any quant optimization session (W4A8, FP8, MXFP4, new models, clip search, calib mixes, …).

## Tools (extension)

| Tool | Role |
|------|------|
| `qauto_init` | name, primary metric, direction, gates, segment reset |
| `qauto_run` | long-timeout measure; parses `METRIC k=v`; runs checks.sh |
| `qauto_log` | keep/discard/crash/gate_failed/checks_failed + ASI |

Command: `/qauto on|off|status|clear`

## Session layout

All session state lives under the experiment root:

```text
debug/<experiment-name>/
  .qauto/
    prompt.md      # living playbook (required)
    measure.sh     # emits METRIC lines (required)
    config.json    # timeouts, gates, gitMode, cleanup
    candidate.yaml # active knobs (typical mutation surface)
    checks.sh      # optional
    ideas.md       # optional
    log.jsonl      # append-only results
  runs/            # per-run artifacts (recommended)
  protocol/        # optional wrappers around crossingbits CLIs
```

Copy starters from the package `templates/` directory.

## Setup

1. Choose an experiment root under `debug/` (never write quantized weights into `hf_models`).
2. Copy templates:
   ```bash
   PKG=.agents/pi-quant-autoresearch
   EXP=debug/<experiment-name>
   mkdir -p "$EXP/.qauto" "$EXP/runs" "$EXP/candidates"
   cp "$PKG/templates/"* "$EXP/.qauto/"
   chmod +x "$EXP/.qauto/measure.sh" "$EXP/.qauto/checks.sh"
   ```
3. Rewrite `.qauto/prompt.md` for **this** objective (model, recipe, metrics, gates, in-scope files).
4. Implement `.qauto/measure.sh` against real quant+eval protocol. It must print `METRIC` lines.
5. Adjust `.qauto/config.json` gates/timeouts. Default timeout is **4h**.
6. Prefer `gitMode: "none"` or `"scope"` with globs limited to candidates — **never** full-tree revert (model dirs are huge).
7. `qauto_init` → baseline `qauto_run` → `qauto_log` → loop. `/qauto on` if resuming.

## METRIC contract

```text
METRIC pooled_kld=0.0412
METRIC mmlu_pref_kld=0.089
METRIC he_pref_kld=0.079
METRIC quant_ok=1
```

- Primary name must match `qauto_init.metric_name`
- `quant_ok=1` is a useful absolute gate
- Baseline-relative gates use `"ref": "baseline"` and optional `factor` (e.g. 1.01)

## Keep rules

1. **Gates first** — failed gate ⇒ `gate_failed` (extension may downgrade a mistaken `keep`)
2. **Checks next** — failed `.qauto/checks.sh` ⇒ `checks_failed`
3. **Primary metric** — improved vs best kept ⇒ `keep`; else `discard`
4. **Crash** — non-zero measure, timeout, or missing primary metric
5. Record `asi`: `{hypothesis, learned, next_focus}` every time — especially failures

## Design rules (quant-specific)

- **Cheap proxy vs promote**: use small model / DEBUG / fewer samples in the hot loop; promote to full target rarely and explicitly (document in prompt.md).
- **Unique `save_dir` per run** — never overwrite baseline artifacts.
- **Single-knob first** unless prompt.md says otherwise.
- **Do not** treat heldout/DEBUG MTP metrics as sole ship criteria for full models.
- Activate venv `/home/liaoxingyu/.venvs/crossing-stack`; never bare `uv run` for torch jobs.
- Pin `CUDA_VISIBLE_DEVICES` to idle GPUs; do not kill foreign processes.
- Triton on Blackwell: `export TRITON_PTXAS_PATH=/usr/local/cuda/bin/ptxas` when needed.

## Loop behavior

- **LOOP** until `/qauto off`, maxIterations, or user interrupt.
- Do not ask “should I continue?” after each run.
- Update `.qauto/prompt.md` “What's been tried” periodically.
- On resume: read prompt.md + tail of log.jsonl + candidate.yaml.

## Anti-patterns

- Using full-repo git checkout as discard (destroys unrelated work / huge artifacts)
- Optimizing only pooled KLD while a protected task regresses (put it in gates)
- Multi-knob jumps with no ablation
- Silent overwrite of previous `save_dir`
- Running measure via bare `bash` instead of `qauto_run` (loses timing/METRIC parse/log discipline)

## Finalize

When stopping, write a short summary into the experiment root (`results/SUMMARY.md`):

- best kept candidate + metrics vs baseline
- dead ends
- recommended promote / ship / abandon


## Safety (hard rules)

- Prefer `gitMode: "none"`; if `"scope"`, only candidate globs — discard never `git clean`s.
- `artifact_dir` cleanup only under the experiment root (`runs/…`); never pass `hf_models` or the experiment root itself.
- Template `measure.sh` exits 1 until you implement a real protocol (`QAUTO_ALLOW_STUB=1` only for wiring tests).
- Put product red lines in **gates**, not only in primary metric.
- Run from the experiment root (or set `workingDir` in `.qauto/config.json`).
