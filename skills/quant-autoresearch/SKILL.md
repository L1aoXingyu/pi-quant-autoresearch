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
    candidate.yaml # active knobs (serial path)
    checks.sh      # optional
    ideas.md       # next-try backlog (refreshed by explore synthesis)
    log.jsonl      # append-only results
    explore/       # direction-explore briefs + fleet outdir pointers
  candidates/      # per-idea YAMLs for mode-B waves (in mutation surface)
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
8. For mode B, copy wave helpers from `templates/launch_wave.sh` + `templates/summarize_wave.py` into `protocol/` (or write equivalents). Document GPU map in `prompt.md`.
9. **Eval DEBUG hygiene**: if quant sets `DEBUG=1`, force `DEBUG=0` before external KLD/eval. `run_kld_eval` collapses to 1 sample when `DEBUG>0` — gate on `number_samples` / min `prefill_length` in measure.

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

## GPU parallelism (A vs B)

`qauto_run` is **sequential by design** (one measure at a time per session; concurrent calls are rejected).
Multi-GPU use is **not** a built-in scheduler — you choose it in `measure.sh` / orchestration and document it in `prompt.md`.

| Mode | What | When |
|------|------|------|
| **A. Single-candidate multi-GPU** | One measure job uses N GPUs (`torchrun` / owner-worker / `CB_EP_QUANT`) to finish *one* quant faster | Large MoE / full-depth targets where wall-clock per candidate dominates |
| **B. Multi-candidate parallel** | Several independent candidates at once, each pinned to different idle GPU(s) via `CUDA_VISIBLE_DEVICES` | Cheap proxies (e.g. Qwen3-8B W4A8 ~15–25 min/candidate) with many single-knob ideas and free cards |

**Prefer B when candidates are independent and fit on 1 (or few) GPUs.** Sweeping `lr`/`iters`/`clip` on 8 free cards as 8 jobs beats serial 1-card loops. Prefer A when one job needs the whole box.

### How to run B (multi-candidate)

`qauto` does **not** fan out parallel `qauto_run`s. Orchestrate outside the single-run lock.
**One main-session coordinator per experiment root** — do not multi-writer `log.jsonl` / `.qauto/candidate.*` from parallel subagents.

#### Conventions (measure.sh contract, not qauto builtins)

Templates/experiments should honor these env vars inside `measure.sh`:

| Env | Role |
|-----|------|
| `QAUTO_CANDIDATE` | Path to the candidate YAML for this job (absolute preferred) |
| `QAUTO_RUN_ID` | Stable slug; drives unique artifact dir |
| `QAUTO_OUT_ROOT` | Default `$EXP/runs`; artifacts at `$QAUTO_OUT_ROOT/$QAUTO_RUN_ID/` |

Derive `save_dir` / model dir from the run id (never a shared path), e.g. `runs/$QAUTO_RUN_ID/model`.

#### Procedure

1. **Baseline first (serial, main session)**  
   `qauto_run` → `qauto_log` until baseline is a **kept or accepted baseline row** with primary + gated metrics.  
   Do **not** start wave ingest if baseline crashed or never logged — baseline-relative gates then silently skip / mis-fire.

2. **Materialize candidates** under `candidates/<slug>.yaml` (full candidate, not a patch). Copy locks from baseline; change one knob unless prompt says otherwise.

3. **Launch wave** (parallel OK), one GPU map per job, unique run ids:
   ```bash
   EXP=/path/to/debug/<experiment>
   cd "$EXP"
   CUDA_VISIBLE_DEVICES=0 QAUTO_CANDIDATE="$EXP/candidates/lr-1e-3.yaml" QAUTO_RUN_ID=lr-1e-3 \
     bash .qauto/measure.sh >"$EXP/logs/lr-1e-3.measure.log" 2>&1 &
   CUDA_VISIBLE_DEVICES=1 QAUTO_CANDIDATE="$EXP/candidates/lr-5e-3.yaml" QAUTO_RUN_ID=lr-5e-3 \
     bash .qauto/measure.sh >"$EXP/logs/lr-5e-3.measure.log" 2>&1 &
   wait
   ```
   Per job collect: exit code, measure log, `runs/<id>/metrics.json` (or greppable `METRIC` lines), artifact dir.

4. **checks.sh is NOT auto-run outside `qauto_run`.**  
   For wave jobs either:
   - invoke `.qauto/checks.sh` at the end of a successful `measure.sh` (export `QAUTO_ARTIFACT_DIR=runs/<id>`), and treat non-zero as `checks_failed` at ingest; **or**
   - put every product red line in **gates** / in-measure hard fails (`quant_ok=0`), not only in checks.sh.
   Template `measure.sh` shows the export + checks pattern. Prefer helpers under `protocol/launch_wave.sh`.

5. **Ingest serially in the main session — finish the whole wave before any new `qauto_run`.**  
   `qauto_log` merges/overrides from `lastParsed` left by the most recent `qauto_run`; interleaving a serial run mid-ingest mis-attributes metrics. For each run id:
   ```bash
   # 1) point active candidate at this idea (provenance / candidate_hash)
   cp -f candidates/<slug>.yaml .qauto/candidate.yaml
   # 2) parse metrics (prefer metrics.json; else METRIC lines)
   # 3) qauto_log with FULL metrics dict + artifact_dir + asi + candidate_id=<slug>
   ```
   Example metric extract:
   ```bash
   rg -n '^METRIC ' "logs/<slug>.measure.log"
   # or: python -c 'import json;print(json.load(open("runs/<slug>/metrics.json"))["metrics"])'
   ```
   Pass **every** gated metric explicitly on `qauto_log` (`metrics={...}`, primary `metric=...`).  
   Missing gated keys → gate machinery may force `gate_failed` / wrong keep.  
   **`qauto_log` re-checks gates and may downgrade your `keep` to `gate_failed`** — trust the tool result, not the intended status.

6. Optional thin serial `qauto_run` only **after** all wave rows are logged.

Rules for B:
- Never oversubscribe a GPU; check `nvidia-smi` before launch.
- Unique run ids / save dirs; no shared write paths; prefer absolute `QAUTO_CANDIDATE`.
- Same code lock, calib lock, and eval protocol as the serial loop.
- Wave size ≤ idle GPUs (or ≤ floor(idle / gpus_per_candidate) for A-inside-B).
- Document mode + GPU map in `.qauto/prompt.md`.
- Prefer `gitMode: "none"` for waves. If `scope`, never glob `candidates/**` in a way that discard reverts sibling wave files still needed for ingest.
- One experiment root ↔ one coordinating session for log/candidate mutations.

### Anti-pattern

Leaving 7/8 GPUs idle on a B-shaped search (cheap dense proxy, many independent knobs) while serially `qauto_run`ing one card — unless memory/debug constraints require it.

## Loop behavior

Autoresearch is not only “run the next YAML”. Canonical loop:

```text
measure wave → serial qauto_log (all jobs) → direction explore (if triggered) → synthesize ideas → next wave
```

- **LOOP** until `/qauto off`, maxIterations, or user interrupt.
- Do not ask “should I continue?” after each run.
- Update `.qauto/prompt.md` “What's been tried” and `.qauto/ideas.md` after each explore synthesis or kept win.
- On resume: read prompt.md + tail of log.jsonl + candidate.yaml + ideas.md + latest `.qauto/explore/*`.
- **Never start explore on a partial wave.** All mode-B jobs must be terminal and **every** outcome `qauto_log`'d first.

## Direction explore (multi-agent brainstorm)

Goal: surface **out-of-distribution next tries**, not another ±ε on a dead axis.

### Family

A **family** is the primary search axis named in `asi` / ideas (examples: `ar_lr`, `ar_iters`, `clip_mode`, `teacher_domain`, `calib_n`, `wc_grid`, `best_ckpt`).  
Same family = same primary knob even if the numeric value changes (`lr=1e-3` and `lr=5e-3` are one family: `ar_lr`).

### When explore is mandatory

After **all** pending measures are logged, explore **must** run if any of:

1. **Wave complete**: last action was a multi-candidate wave (`≥2` jobs), kept or not; **or**
2. **Anti-thrash**: `≥3` consecutive `discard`/`gate_failed`/`checks_failed` in the **same family** (serial or within successive waves); **or**
3. **Stale backlog**: `.qauto/ideas.md` has no remaining **viable novel** ideas (empty, all tried, or only same-family ±ε); **or**
4. **User asks** to brainstorm / explore / “think next”; **or**
5. Primary improved but a **gated** metric is tight/noisy and next step is unclear.

Triggers 1–3 are **not optional**. Do not “save time” by skipping them on cheap proxies — thrash costs more GPU than a 5-model read-only fleet.

### When explore may be skipped (narrow)

Skip **only** if **all** hold:
- next job is a **single** follow-up of a **kept** win (reproduce on same seed, or one-knob ablation of that win), **and**
- family is unchanged **by design** (ablation), **and**
- `ideas.md` still has other novel families queued for the wave after this follow-up, **and**
- you record `explore_skipped: kept_followup/<slug>` in ASI / prompt.md.

**Forbidden skip rationales:** `asi.next_focus` after discards; “try neighboring lr”; “fleet is slow”; “one more in this family”.

### Post-explore invariant

After a mandatory explore, the **next nontrivial wave** (`≥2` candidates, or the next serial try if not using B) must include **≥1 new family** not in the dead/thrash set, **unless** you record an evidence-backed exception in `.qauto/explore/<ts>/exception.md` (why same-family, what metric proves it).

### How (default: herdr multi-agent fleet)

Prefer **visible multi-model TUI** via herdr-multi-agent (usual five). Headless subagents OK if TUI unavailable — same prompt contract.

Optional overlap: if GPUs would idle, you may launch a **pre-queued** backlog wave from an earlier ideas.md **concurrently** with explore, but do not invent new candidates mid-flight without synthesis.

1. **Main agent writes a read-only brief** to `.qauto/explore/<ts>/brief.md` (also store fleet `outdir` pointer there):
   - objective, primary, gates, code/calib locks
   - **mutation surface**: in-scope knobs + allowed values / ranges (from prompt.md)
   - baseline + best-kept metrics
   - last wave table: slug, family, metrics, status (after full ingest)
   - what's been tried + **dead families**
   - GPU budget / proxy vs promote constraints
2. **Launch fleet** — prompt must say read-only and forbid tool side effects:
   ```text
   READ-ONLY REVIEW/BRAINSTORM — do not edit files, do not run GPU jobs,
   do not call qauto_init / qauto_run / qauto_log, do not close tabs.

   Independently propose next quant experiments. Prefer new families over
   another ±ε on a dead axis. Cap at 7 IDEAS.

   End with:
   VERDICT: <search health one-liner>
   IDEAS:
   - id: <short-slug>
     family: <family_id>
     hypothesis: ...
     candidate_delta: ...      # single-knob preferred
     why_new: ...              # vs tried/dead families
     evidence: ...             # which log rows motivate this
     expected_signal: ...      # METRIC/gate movement
     cost: cheap|promote
     priority: high|med|low
   RISKS: ...
   CONFIDENCE: low|medium|high
   ```
3. **Main agent synthesizes** (sole writer of experiment state):
   - cluster; drop dead-family dupes; require `family` on every kept idea
   - rank: novelty × expected signal × cost × gate safety
   - write `.qauto/ideas.md` + materialize `candidates/<slug>.yaml` for the next wave
   - update prompt.md what's-been-tried + next wave plan + `Last explore:`
   - enforce post-explore invariant before launch
4. **Fleet never mutates** candidates, code, measure.sh, or qauto state. Main = mutate + run + log.

### Explore anti-patterns

- Solo `next_focus` lr-walk forever (explore-theater)
- Skipping explore via discard-time `next_focus` boilerplate
- Explore brief without metrics / mutation surface
- Mid-wave explore on partial results
- Taking fleet majority over gates/locks
- Fleet calling qauto_* or launching GPU jobs
- Post-explore wave that is 100% same dead family with no exception file

## Anti-patterns

- Using full-repo git checkout as discard (destroys unrelated work / huge artifacts)
- Optimizing only pooled KLD while a protected task regresses (put it in gates)
- Multi-knob jumps with no ablation
- Silent overwrite of previous `save_dir`
- Running measure via bare `bash` instead of `qauto_run` **in the serial path** (loses timing/METRIC parse/log discipline). Parallel wave measures may call `measure.sh` directly, but results must still be `qauto_log`'d with the same METRIC/gates/ASI contract.
- Serial 1-GPU knob sweeps when many idle GPUs and independent candidates make **mode B** obviously better
- **Local search only** after failures — no multi-agent explore, so the loop thrash-rotates one family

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
