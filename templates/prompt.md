# Quant Autoresearch

## Objective
Improve quantization quality for the target model/recipe described below.
Fill this section before the first baseline run.

- **Model**:
- **Dtype / granularity**:
- **Baseline recipe / candidate**:
- **Eval protocol**:

## Metrics
- **Primary**: `<name>` (lower|higher) — must match `qauto_init.metric_name` and `METRIC` lines from measure.sh
- **Secondary**: list tradeoff monitors (per-dataset KLD, decode KLD, NMSE, pass@1, …)

## Hard gates
Document gates mirrored in `.qauto/config.json` / `qauto_init`.
Examples:
- quant must succeed (`quant_ok == 1`)
- no regression vs baseline on a protected metric (baseline-relative gate)

## How to run
```bash
bash .qauto/measure.sh
```
Emits `METRIC name=value` lines. Optional `.qauto/checks.sh` runs after a passing measure.

## Mutation surface (in scope)
- `.qauto/candidate.yaml`
- `candidates/**` (mode-B per-idea YAMLs)
- `.qauto/ideas.md`, `.qauto/explore/**` (explore briefs / exceptions)
- Only other files explicitly listed here

## Off limits
- Shared base checkpoints under `hf_models`
- Eval protocol / reference caches (unless the experiment is about eval itself)
- Unrelated repo refactors
- Deleting other users' GPU jobs or debug runs

## Search policy
1. Single-knob changes first; multi-knob only after reproduced single-knob wins
2. Primary metric decides keep vs discard **only if gates pass**
3. Annotate every `qauto_log` with `asi`: hypothesis, learned, next_focus
4. After repeated failures in one family, switch family (anti-thrash)
5. Expensive full-model promote runs are rare — prefer cheap proxy loops when configured
6. Canonical loop: `wave → log all → explore(if triggered) → synthesize → next wave` — not endless neighboring knobs

## GPU parallelism
Pick and document one (see quant-autoresearch skill **A vs B**):
- **A — single-candidate multi-GPU**: one measure uses N GPUs to finish faster (large MoE / full target).
- **B — multi-candidate parallel** (default when proxy fits 1 GPU and cards are idle): wave of independent `measure.sh` jobs, each `CUDA_VISIBLE_DEVICES=<id>` + unique `QAUTO_RUN_ID` / `runs/$QAUTO_RUN_ID`; baseline `qauto_run`+`qauto_log` first; **serial** `qauto_log` ingest of full metrics (finish wave before next `qauto_run`); wave must run `checks.sh` or put red lines in gates.
- GPU map this session: _(e.g. B on 0–7, 1 GPU/candidate)_

## Direction explore
Skill is source of truth. Summary:
- **Mandatory** after: multi-candidate wave (`≥2`) OR `≥3` consecutive same-family fails OR stale `ideas.md` OR user ask
- **Family** = primary knob axis (`ar_lr`, `clip_mode`, …) — value changes do not make a new family
- **Skip only** kept-win single reproduce/ablate with novel ideas still queued; record `explore_skipped:`
- Full wave must be logged before explore; brief at `.qauto/explore/<ts>/brief.md` including **mutation surface**
- Fleet read-only: no edits, no GPU, no `qauto_*`; IDEAS need `family` + `evidence`
- Next nontrivial wave must include a **new family** unless `.qauto/explore/<ts>/exception.md`
- Last explore: _(timestamp / outdir / top picked ideas)_

## What's been tried
(Update as the loop runs.)
