# pi-quant-autoresearch

Quantization-focused autonomous experiment loop for [pi](https://pi.dev/).

Inspired by [pi-autoresearch](https://github.com/davebcn87/pi-autoresearch), but shaped for
crossingbits-style quantization work: long GPU jobs, multi-metric quality gates, candidate
YAML/env mutation, and large artifacts that must not ride git keep/revert.

## What it is

| Layer | Role |
|-------|------|
| **Extension** | Tools, session log, widget, `/qauto` command |
| **Skill** | Domain playbook: how to set up a quant loop |
| **Templates** | Starter `.qauto/` files (generic — not tied to one recipe) |

## Install

From this repo (project-local):

```bash
pi install -l /home/liaoxingyu/crossingbits--autoround/.agents/pi-quant-autoresearch
```

Or user-global:

```bash
pi install /home/liaoxingyu/crossingbits--autoround/.agents/pi-quant-autoresearch
```

Then `/reload` in pi, or start a new session.

## Quick start

```text
/skill:quant-autoresearch
```

Or manually:

1. Create an experiment root under `debug/<name>/`
2. Copy templates into `<root>/.qauto/`
3. Fill `prompt.md`, wire `measure.sh` to your quant+eval protocol
4. `/qauto on` → `qauto_init` → baseline `qauto_run` → `qauto_log` → loop

## Tools

| Tool | Purpose |
|------|---------|
| `qauto_init` | Start/reset a segment: name, primary metric, direction, optional gates |
| `qauto_run` | Run measure command (long default timeout), parse `METRIC` lines |
| `qauto_log` | Record keep/discard/crash/gate_failed; optional scoped git; artifact notes |

## Session files (`.qauto/`)

| File | Purpose |
|------|---------|
| `prompt.md` | Living playbook — a fresh agent resumes from this |
| `measure.sh` | Emits `METRIC name=value` lines |
| `checks.sh` | Optional hard checks after a passing measure |
| `log.jsonl` | Append-only run log |
| `config.json` | Timeouts, gates, git mode, scope, workingDir |
| `ideas.md` | Backlog of next tries (filled/refreshed by direction-explore synthesis) |
| `explore/` | Explore briefs, fleet outdir pointers, optional same-family exceptions |
| `candidate.*` | Active knobs/YAML the agent mutates |

## Design differences vs generic autoresearch

1. **Session dir is `.qauto/`** — no clash with pi-autoresearch `.auto/`
2. **Default timeout is hours-scale**, not 10 minutes
3. **Gates are first-class** — metric constraints can force `gate_failed` even if the agent wants `keep`
4. **Git is opt-in and scoped** — default `gitMode: "none"`; `scope` only touches listed globs (never model weights)
5. **Artifacts are explicit** — `artifact_dir` on log; cleanup policy in config
6. **No single-metric fanaticism in the skill** — primary optimizes; gates protect quality red lines
7. **Not recipe-specific** — W4A8 / FP8 / MXFP4 / new models are all valid cases via templates

## Config sketch

```json
{
  "workingDir": ".",
  "maxIterations": 40,
  "defaultTimeoutSeconds": 14400,
  "checksTimeoutSeconds": 1800,
  "gitMode": "scope",
  "scopeGlobs": ["candidates/**", ".qauto/candidate.*"],
  "gates": [
    { "metric": "quant_ok", "op": "==", "value": 1 },
    { "metric": "he_pref_kld", "op": "<=", "ref": "baseline", "factor": 1.01 }
  ],
  "artifactCleanup": "on_discard"
}
```

## Loop contract

```
edit candidate → qauto_run (measure.sh) → evaluate gates → qauto_log → keep or discard → repeat
```

- **keep**: primary improved (or equal + simpler) and all gates pass
- **discard**: no improvement
- **gate_failed**: measure ok but hard constraint failed (never keep)
- **crash**: non-zero exit / timeout / missing primary metric

## GPU parallelism

`qauto_run` stays **one-at-a-time** (no built-in multi-run scheduler). Multi-GPU is an experiment-layer choice — see the skill section **GPU parallelism (A vs B)**:

- **A — single-candidate multi-GPU**: speed up one quant (`torchrun` / EP / owner-worker).
- **B — multi-candidate parallel** (often best for cheap proxies): many independent `measure.sh` jobs, each with its own `CUDA_VISIBLE_DEVICES` + unique run id; after the wave, **serially** ingest each result with `qauto_log` (full metrics + ASI; finish the wave before any new `qauto_run`).

`checks.sh` runs only inside `qauto_run` — wave jobs must call checks themselves or encode red lines as gates. `QAUTO_CANDIDATE` / `QAUTO_RUN_ID` are **measure.sh conventions**, not extension builtins. One coordinator session per experiment root. See skill for the full wave/ingest contract.

Helpers (copy into `debug/<exp>/protocol/`):
- `templates/launch_wave.sh` — GPU×slug wave fan-out
- `templates/summarize_wave.py` — collect `runs/<wave>-<slug>/metrics.json`

If quant uses `DEBUG=1`, force `DEBUG=0` before KLD (`run_kld_eval` → 1 sample when DEBUG).

Document the mode in `.qauto/prompt.md`. Do not leave a box of idle GPUs on a B-shaped search without a reason.

## Direction explore (avoid thrashing)

Canonical loop: `measure wave → serial qauto_log (all jobs) → direction explore (if triggered) → synthesize ideas → next wave`.

**Mandatory explore** after: multi-candidate wave (`≥2`) **or** `≥3` consecutive same-**family** fails **or** stale/empty `ideas.md` (plus user ask).  
**Skip only** for a single follow-up of a **kept** win (reproduce/ablate) with novel ideas still queued — never via discard-time `next_focus`.  
Post-explore wave must include a **new family** unless an evidence-backed exception is filed under `.qauto/explore/`.

Fleet = read-only brainstorm (no `qauto_*`, no GPU). Main synthesizes into `.qauto/ideas.md` + `candidates/`. Briefs live in `.qauto/explore/<ts>/brief.md`. See skill for family definition + IDEAS trailer schema.

## Tests

```bash
cd .agents/pi-quant-autoresearch && npm test
```


## Safety notes (post-review)

- Runtime state is module-scoped (not hung on `ExtensionContext`).
- `before_agent_start` injects via `systemPrompt` (not a non-existent suffix field).
- Scoped git **never** runs `git clean` (untracked run artifacts survive discard).
- Artifact cleanup only deletes strict subdirectories of the experiment `workDir`, never `.qauto/` or `hf_models`.
- `keep_best_only` is an alias of `on_discard` (only discard paths are cleaned).
- Baseline-relative gates skip crash/checks_failed first runs.
- `qauto_run` is sequential and rejects concurrent invocation (parallel candidate waves launch `measure.sh` outside `qauto_run`, then ingest via `qauto_log`; see skill A vs B).
- Template `measure.sh` fails closed until a real protocol is wired (`QAUTO_ALLOW_STUB=1` for dry wiring only).
