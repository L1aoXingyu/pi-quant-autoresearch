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
- `.qauto/candidate.yaml` (or `candidates/**`)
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

## What's been tried
(Update as the loop runs.)
