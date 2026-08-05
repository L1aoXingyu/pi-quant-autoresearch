/**
 * quant-autoresearch — Pi extension entry.
 * Long jobs delegated to ./run.ts; gates/metrics/state are pure modules.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "@sinclair/typebox";
import * as fs from "node:fs";
import * as path from "node:path";

import { evaluateGates, normalizeGates, type GateSpec } from "./gates.ts";
import {
  formatNum,
  isBetter,
  isMeasureCommand as measureCmdOk,
  isValidMetric,
  mapToRecord,
  parseMetricLines,
  relativeDelta,
  resolveTimeoutSec,
} from "./metrics.ts";
import { maybeCleanupArtifact as safeCleanupArtifact } from "./cleanup.ts";
import { QAUTO_DIR, ensureQautoDir, sessionFilePath } from "./paths.ts";
import { runChecks, runCommand } from "./run.ts";
import {
  appendJsonl, applyConfigOverlays, baselineMetric, baselineMetricsMap, bestKeptMetric, cloneState, emptyState,
  loadStateFromJsonl, needsBaseline, readConfigFile, refreshConfidence, segmentResults,
  type QautoConfig, type RunRecord, type RunStatus, type SessionState,
} from "./state.ts";

interface Runtime {
  mode: boolean;
  state: SessionState;
  lastDuration: number | null;
  lastChecks: { pass: boolean; output: string; duration: number } | null;
  lastParsed: Record<string, number> | null;
  running: { startedAt: number; command: string } | null;
  initMaxSet: boolean;
}

// Module-level runtime — ExtensionContext is not a stable bag across tool calls.
const RUNTIME: Runtime = {
  mode: false,
  state: emptyState(),
  lastDuration: null,
  lastChecks: null,
  lastParsed: null,
  running: null,
  initMaxSet: false,
};
function getRuntime(_ctx?: ExtensionContext): Runtime {
  return RUNTIME;
}

function resolveWorkDir(ctxCwd: string): { workDir: string; config: QautoConfig } {
  let config = readConfigFile(sessionFilePath(ctxCwd, "config"));
  let workDir = ctxCwd;
  if (config.workingDir) {
    workDir = path.isAbsolute(config.workingDir)
      ? config.workingDir
      : path.resolve(ctxCwd, config.workingDir);
    config = { ...readConfigFile(sessionFilePath(workDir, "config")), ...config, workingDir: config.workingDir };
  }
  return { workDir, config };
}

function hydrateState(workDir: string, runtime: Runtime, config: QautoConfig, opts?: { preferConfigMax?: boolean }): void {
  if (runtime.state.results.length === 0 && runtime.state.name === null) {
    runtime.state = loadStateFromJsonl(workDir);
  }
  applyConfigOverlays(runtime.state, config, {
    preferConfigMax: opts?.preferConfigMax ?? !runtime.initMaxSet,
  });
}

function updateWidget(ctx: ExtensionContext): void {
  const runtime = getRuntime();
  if (!runtime.mode) { ctx.ui.setWidget("qauto", undefined); return; }
  const state = runtime.state;
  const seg = segmentResults(state);
  const kept = seg.filter((r) => r.status === "keep").length;
  const failed = seg.filter((r) => r.status === "crash" || r.status === "gate_failed" || r.status === "checks_failed").length;
  const base = baselineMetric(state);
  const best = bestKeptMetric(state) ?? base;
  const lines: string[] = [state.name ? `qauto: ${state.name}` : "qauto"];
  if (runtime.running) {
    const sec = ((Date.now() - runtime.running.startedAt) / 1000).toFixed(0);
    lines.push(`RUNNING ${sec}s  ${runtime.running.command.slice(0, 80)}`);
  }
  lines.push(`runs=${seg.length}${state.maxExperiments ? `/${state.maxExperiments}` : ""}  keep=${kept}  fail=${failed}` +
    (state.confidence !== null ? `  conf=${state.confidence.toFixed(1)}x` : ""));
  if (base !== null) {
    lines.push(`baseline ${state.metricName}=${formatNum(base, state.metricUnit)}` +
      (best !== null && best !== base ? `  best=${formatNum(best, state.metricUnit)}` : ""));
  }
  if (seg.length) {
    const last = seg[seg.length - 1];
    lines.push(`last #${last.run} ${last.status}: ${last.description.slice(0, 60)}`);
  }
  ctx.ui.setWidget("qauto", lines);
}

function isMeasureCommand(command: string, workDir: string): boolean {
  const measure = sessionFilePath(workDir, "measure");
  if (!fs.existsSync(measure)) return true;
  const rel = path.relative(workDir, measure).split(path.sep).join("/");
  return measureCmdOk(command, [rel, `${QAUTO_DIR}/measure.sh`]);
}

function tail(text: string, maxLines = 12, maxChars = 3500): string {
  const lines = text.split("\n");
  let out = (lines.length > maxLines ? lines.slice(-maxLines) : lines).join("\n");
  if (out.length > maxChars) out = out.slice(-maxChars);
  return out;
}

function snapshotCandidate(workDir: string, candidatePath?: string): string | undefined {
  const rel = candidatePath || path.join(QAUTO_DIR, "candidate.yaml");
  const full = path.isAbsolute(rel) ? rel : path.join(workDir, rel);
  try {
    if (!fs.existsSync(full)) return undefined;
    const text = fs.readFileSync(full, "utf-8");
    return text.length > 8000 ? `${text.slice(0, 8000)}\n...(truncated)` : text;
  } catch { return undefined; }
}

async function scopedGit(pi: ExtensionAPI, workDir: string, mode: "commit" | "revert", scopeGlobs: string[], message?: string): Promise<string> {
  if (!scopeGlobs.length) return "gitMode=scope but scopeGlobs empty — skipped";
  const execOpts = { cwd: workDir, timeout: 30000 };
  if (mode === "commit") {
    const add = await pi.exec("git", ["add", "--", ...scopeGlobs], execOpts);
    if (add.code !== 0) return `git add failed: ${(add.stderr || add.stdout).slice(0, 200)}`;
    const diff = await pi.exec("git", ["diff", "--cached", "--quiet"], execOpts);
    if (diff.code === 0) return "nothing to commit in scope";
    const commit = await pi.exec("git", ["commit", "-m", message || "qauto keep"], execOpts);
    if (commit.code !== 0) return `git commit failed: ${(commit.stderr || commit.stdout).slice(0, 200)}`;
    const sha = await pi.exec("git", ["rev-parse", "--short=7", "HEAD"], execOpts);
    return `committed ${(sha.stdout || "").trim()}`;
  }
  // Never git clean — untracked run artifacts / models must survive discard.
  const checkout = await pi.exec("git", ["checkout", "--", ...scopeGlobs], execOpts);
  return `reverted tracked scope (checkout exit ${checkout.code}; clean disabled)`;
}

async function maybeCleanupArtifact(
  artifactDir: string | undefined,
  status: RunStatus,
  cleanup: QautoConfig["artifactCleanup"],
  workDir: string,
): Promise<string | null> {
  return safeCleanupArtifact(artifactDir, status, cleanup, workDir);
}

const InitParams = Type.Object({
  name: Type.String({ description: "Human-readable session name" }),
  metric_name: Type.String({ description: "Primary metric name matching METRIC lines" }),
  metric_unit: Type.Optional(Type.String()),
  direction: Type.Optional(Type.String({ description: "lower or higher (default lower)" })),
  max_iterations: Type.Optional(Type.Number()),
  gates: Type.Optional(Type.Array(Type.Object({
    metric: Type.String(),
    op: Type.String(),
    value: Type.Optional(Type.Number()),
    ref: Type.Optional(Type.String()),
    factor: Type.Optional(Type.Number()),
    name: Type.Optional(Type.String()),
  }))),
});

const RunParams = Type.Object({
  command: Type.String({ description: "Prefer: bash .qauto/measure.sh" }),
  timeout_seconds: Type.Optional(Type.Number()),
  checks_timeout_seconds: Type.Optional(Type.Number()),
});

const LogParams = Type.Object({
  status: StringEnum(["keep", "discard", "crash", "gate_failed", "checks_failed"] as const),
  metric: Type.Number(),
  description: Type.String(),
  metrics: Type.Optional(Type.Object({}, { additionalProperties: Type.Number() })),
  candidate_id: Type.Optional(Type.String()),
  artifact_dir: Type.Optional(Type.String()),
  commit: Type.Optional(Type.String()),
  asi: Type.Optional(Type.Object({}, { additionalProperties: Type.Any() })),
  force: Type.Optional(Type.Boolean()),
});

export default function (pi: ExtensionAPI) {
  pi.on("session_start", async (_e, ctx) => {
    const runtime = getRuntime();
    try {
      const { workDir, config } = resolveWorkDir(ctx.cwd);
      if (fs.existsSync(sessionFilePath(workDir, "log")) || fs.existsSync(sessionFilePath(workDir, "prompt"))) {
        hydrateState(workDir, runtime, config);
        if (runtime.state.results.length > 0 || runtime.state.name) {
          runtime.mode = true;
          updateWidget(ctx);
        }
      }
    } catch { /* ignore */ }
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const runtime = getRuntime();
    if (!runtime.mode) return;
    const { workDir } = resolveWorkDir(ctx.cwd);
    const promptPath = sessionFilePath(workDir, "prompt");
    if (!fs.existsSync(promptPath)) return;
    try {
      const prompt = fs.readFileSync(promptPath, "utf-8");
      const clip = prompt.length > 12000 ? `${prompt.slice(0, 12000)}
...(truncated)` : prompt;
      const suffix =
        `

# Quant autoresearch (.qauto)
Follow .qauto/prompt.md. Use qauto_run/qauto_log. ` +
        `Primary guides keep/discard; hard gates block keep on failure.

## .qauto/prompt.md
${clip}
`;
      return { systemPrompt: `${event.systemPrompt}${suffix}` };
    } catch { return; }
  });

  pi.registerTool({
    name: "qauto_init",
    label: "Qauto Init",
    description: "Initialize or re-segment a quant-autoresearch session.",
    promptSnippet: "Start/reset a quant autoresearch segment",
    executionMode: "sequential",
    parameters: InitParams,
    async execute(_id, params, _s, _u, ctx) {
      const { workDir, config } = resolveWorkDir(ctx.cwd);
      ensureQautoDir(workDir);
      const runtime = getRuntime();
      hydrateState(workDir, runtime, config);
      if (params.direction !== undefined && params.direction !== "lower" && params.direction !== "higher") {
        return {
          content: [{ type: "text", text: `Invalid direction '${params.direction}'. Use "lower" or "higher".` }],
          details: {},
        };
      }
      const direction = params.direction === "higher" ? "higher" : "lower";
      const gates = normalizeGates(params.gates ?? config.gates ?? []);
      let maxExp: number | null = null;
      if (typeof params.max_iterations === "number" && params.max_iterations > 0) {
        maxExp = Math.floor(params.max_iterations);
        runtime.initMaxSet = true;
      } else if (config.maxIterations) {
        maxExp = config.maxIterations;
      }
      if (runtime.state.results.length > 0) {
        runtime.state.currentSegment += 1;
        runtime.state.secondaryNames = [];
      }
      runtime.state.name = params.name;
      runtime.state.metricName = params.metric_name;
      runtime.state.metricUnit = params.metric_unit ?? "";
      runtime.state.direction = direction;
      runtime.state.gates = gates;
      runtime.state.maxExperiments = maxExp;
      runtime.state.confidence = null;
      runtime.mode = true;
      appendJsonl(workDir, {
        type: "config", name: params.name, metricName: params.metric_name,
        metricUnit: params.metric_unit ?? "", direction, gates, maxExperiments: maxExp, timestamp: Date.now(),
      });
      updateWidget(ctx);
      const gateDesc = gates.length === 0 ? "no hard gates" : gates.map((g) => g.name || `${g.metric} ${g.op}`).join("; ");
      return {
        content: [{ type: "text", text:
          `Initialized segment ${runtime.state.currentSegment}\nname: ${params.name}\nprimary: ${params.metric_name} (${direction})\n` +
          `workDir: ${workDir}\ngates: ${gateDesc}\nmax: ${maxExp ?? "unlimited"}\nNext: qauto_run then qauto_log.` }],
        details: { state: cloneState(runtime.state), workDir },
      };
    },
    renderCall(args, theme) {
      return new Text(theme.fg("toolTitle", theme.bold("qauto_init ")) + theme.fg("dim", args.name), 0, 0);
    },
  });

  pi.registerTool({
    name: "qauto_run",
    label: "Qauto Run",
    description: "Run measure command (long timeout), parse METRIC lines, optional checks.sh.",
    promptSnippet: "Run timed quant measure and parse METRIC lines",
    executionMode: "sequential",
    promptGuidelines: [
      "Use qauto_run for measure/eval jobs.",
      "After qauto_run, always call qauto_log.",
      "Default timeouts are hours-scale for full quant runs.",
    ],
    parameters: RunParams,
    async execute(_id, params, signal, onUpdate, ctx) {
      const { workDir, config } = resolveWorkDir(ctx.cwd);
      const runtime = getRuntime();
      hydrateState(workDir, runtime, config);
      const state = runtime.state;
      if (runtime.running) {
        return {
          content: [{ type: "text", text: `ERROR: qauto_run already in progress: ${runtime.running.command}` }],
          details: { crashed: true },
        };
      }
      if (state.maxExperiments !== null && segmentResults(state).length >= state.maxExperiments) {
        return { content: [{ type: "text", text: `Max experiments reached (${state.maxExperiments}).` }], details: {} };
      }
      if (!isMeasureCommand(params.command, workDir)) {
        return {
          content: [{ type: "text", text: `ERROR: must invoke .qauto/measure.sh (env prefixes OK)\nExample: bash .qauto/measure.sh\nGot: ${params.command}` }],
          details: { crashed: true },
        };
      }
      const timeoutSec = resolveTimeoutSec(params.timeout_seconds, config.defaultTimeoutSeconds ?? 14400);
      const checksTimeoutSec = resolveTimeoutSec(params.checks_timeout_seconds, config.checksTimeoutSeconds ?? 1800);
      runtime.running = { startedAt: Date.now(), command: params.command };
      runtime.mode = true;
      updateWidget(ctx);
      let result;
      try {
        result = await runCommand(params.command, {
          cwd: workDir,
          timeoutMs: timeoutSec * 1000,
          signal,
          onTick: (info) => {
            if (!onUpdate) return;
            onUpdate({
              content: [{ type: "text", text: `elapsed ${(info.elapsedMs / 1000).toFixed(0)}s\n${tail(info.tail)}` }],
              details: { phase: "running", elapsed: info.elapsedMs / 1000 },
            });
            updateWidget(ctx);
          },
        });
      } catch (e) {
        runtime.running = null; updateWidget(ctx);
        return { content: [{ type: "text", text: `Run error: ${e instanceof Error ? e.message : String(e)}` }], details: { crashed: true } };
      }
      runtime.running = null;
      runtime.lastDuration = result.durationSeconds;
      updateWidget(ctx);
      if (result.aborted) {
        return { content: [{ type: "text", text: "Run aborted." }], details: { aborted: true, durationSeconds: result.durationSeconds } };
      }
      const parsed = mapToRecord(parseMetricLines(result.output));
      runtime.lastParsed = Object.keys(parsed).length ? parsed : null;
      const primaryName = state.metricName || "metric";
      const parsedPrimary = isValidMetric(parsed[primaryName]) ? parsed[primaryName] : null;
      let checksPass: boolean | null = null;
      let checksOutput = "";
      let checksDuration = 0;
      let checksTimedOut = false;
      const checksPath = sessionFilePath(workDir, "checks");
      const measureOk = result.exitCode === 0 && !result.timedOut;
      if (measureOk && fs.existsSync(checksPath)) {
        const cr = await runChecks(checksPath, { cwd: workDir, timeoutMs: checksTimeoutSec * 1000, signal });
        checksPass = cr.pass; checksOutput = cr.output; checksDuration = cr.durationSeconds; checksTimedOut = cr.timedOut;
        runtime.lastChecks = { pass: cr.pass, output: cr.output, duration: cr.durationSeconds };
      } else runtime.lastChecks = null;

      let suggestion: RunStatus = "keep";
      if (!measureOk) suggestion = "crash";
      else if (checksPass === false) suggestion = "checks_failed";
      else if (parsedPrimary === null && state.metricName) suggestion = "crash";
      else if (parsedPrimary !== null) {
        const gatesToEval = segmentResults(state).length === 0
          ? state.gates.filter((g) => g.ref !== "baseline") : state.gates;
        const gr = evaluateGates(gatesToEval, { metrics: { ...parsed }, baselineMetrics: baselineMetricsMap(state) });
        if (!gr.ok) suggestion = "gate_failed";
        else {
          const best = bestKeptMetric(state) ?? baselineMetric(state);
          if (best !== null && !isBetter(parsedPrimary, best, state.direction) && segmentResults(state).length > 0) suggestion = "discard";
          else suggestion = "keep";
        }
      }

      let text = result.timedOut
        ? `TIMED OUT after ${result.durationSeconds.toFixed(1)}s\n`
        : `exit=${result.exitCode}  wall=${result.durationSeconds.toFixed(1)}s\n`;
      if (result.fullOutputPath) text += `full log: ${result.fullOutputPath}\n`;
      if (runtime.lastParsed) {
        text += "METRICS:\n";
        for (const [k, v] of Object.entries(runtime.lastParsed)) {
          text += `  ${k}=${v}${k === primaryName ? " (primary)" : ""}\n`;
        }
      } else text += "No METRIC lines found.\n";
      if (checksPass !== null) {
        text += checksPass
          ? `checks: PASS (${checksDuration.toFixed(1)}s)\n`
          : `checks: FAIL (${checksDuration.toFixed(1)}s)${checksTimedOut ? " timeout" : ""}\n${tail(checksOutput, 40)}\n`;
      }
      text += `\nSuggested status: ${suggestion}\nCall qauto_log next.\n\n--- tail ---\n${tail(result.output)}\n`;
      return {
        content: [{ type: "text", text }],
        details: {
          exitCode: result.exitCode, durationSeconds: result.durationSeconds, timedOut: result.timedOut,
          parsedMetrics: runtime.lastParsed, parsedPrimary, suggestion, checksPass, fullOutputPath: result.fullOutputPath,
        },
      };
    },
    renderCall(args, theme) {
      return new Text(theme.fg("toolTitle", theme.bold("qauto_run ")) + theme.fg("dim", args.command.slice(0, 60)), 0, 0);
    },
  });

  pi.registerTool({
    name: "qauto_log",
    label: "Qauto Log",
    description: "Record result; re-check gates; optional scoped git and artifact cleanup.",
    promptSnippet: "Log quant run keep/discard/crash/gate_failed",
    executionMode: "sequential",
    promptGuidelines: [
      "Always qauto_log after qauto_run.",
      "Annotate asi with hypothesis/learned/next_focus.",
      "Do not keep when gates fail unless force=true.",
    ],
    parameters: LogParams,
    async execute(_id, params, _s, _u, ctx) {
      const { workDir, config } = resolveWorkDir(ctx.cwd);
      const runtime = getRuntime();
      hydrateState(workDir, runtime, config);
      const state = runtime.state;
      let primary = params.metric;
      const secondary = { ...(params.metrics ?? {}) } as Record<string, number>;
      let note = "";
      if (runtime.lastParsed) {
        const pName = state.metricName;
        if (isValidMetric(runtime.lastParsed[pName]) && params.metric !== runtime.lastParsed[pName]) {
          note = ` (primary from lastParsed ${runtime.lastParsed[pName]} vs agent ${params.metric})`;
          primary = runtime.lastParsed[pName];
        }
        for (const [k, v] of Object.entries(runtime.lastParsed)) {
          if (k !== pName && secondary[k] === undefined) secondary[k] = v;
        }
      }
      const allMetrics: Record<string, number> = { ...secondary, [state.metricName]: primary };
      let status: RunStatus = params.status;
      let gateFailures: unknown[] = [];
      if (status === "keep" && runtime.lastChecks && !runtime.lastChecks.pass) status = "checks_failed";
      if (status === "keep" || status === "discard" || status === "gate_failed") {
        const gates: GateSpec[] = needsBaseline(state) ? state.gates.filter((g) => g.ref !== "baseline") : state.gates;
        const gr = evaluateGates(gates, { metrics: allMetrics, baselineMetrics: baselineMetricsMap(state) });
        if (!gr.ok) {
          gateFailures = gr.failures;
          if (status === "keep" && !params.force) status = "gate_failed";
        }
      }
      const base = baselineMetric(state);
      const best = bestKeptMetric(state) ?? base;
      if (status === "keep" && best !== null && isValidMetric(primary) && !needsBaseline(state)) {
        if (!isBetter(primary, best, state.direction)) note += " (warning: primary did not beat best kept)";
      }
      for (const k of Object.keys(secondary)) {
        if (!state.secondaryNames.includes(k)) state.secondaryNames.push(k);
      }
      const runNumber = state.results.length + 1;
      const rec: RunRecord = {
        run: runNumber, segment: state.currentSegment, status, metric: primary, metrics: secondary,
        description: params.description, timestamp: Date.now(), confidence: null,
      };
      if (params.candidate_id) rec.candidate_id = params.candidate_id;
      if (params.artifact_dir) rec.artifact_dir = params.artifact_dir;
      if (params.commit) rec.commit = params.commit;
      if (params.asi) rec.asi = params.asi as Record<string, unknown>;
      if (gateFailures.length) rec.gate_failures = gateFailures;
      const candPath = config.candidatePath || path.join(QAUTO_DIR, "candidate.yaml");
      const candFull = path.isAbsolute(candPath) ? candPath : path.join(workDir, candPath);
      try {
        if (fs.existsSync(candFull)) {
          const { createHash } = await import("node:crypto");
          const hash = createHash("sha256").update(fs.readFileSync(candFull)).digest("hex").slice(0, 16);
          rec.asi = { ...(rec.asi ?? {}), candidate_hash: hash, candidate_path: candPath };
        }
      } catch { /* ignore */ }
      state.results.push(rec);
      refreshConfidence(state);
      rec.confidence = state.confidence;
      appendJsonl(workDir, { ...rec });

      let gitMsg = "";
      if ((config.gitMode ?? "none") === "scope") {
        const globs = config.scopeGlobs ?? [`${QAUTO_DIR}/candidate.*`, "candidates/**"];
        gitMsg = status === "keep"
          ? await scopedGit(pi, workDir, "commit", globs, `qauto keep: ${params.description}\n\n${state.metricName}=${primary}`)
          : await scopedGit(pi, workDir, "revert", globs);
      }
      const cleanupMsg = await maybeCleanupArtifact(params.artifact_dir, status, config.artifactCleanup, workDir);
      runtime.lastChecks = null; runtime.lastParsed = null;
      const wall = runtime.lastDuration; runtime.lastDuration = null;
      updateWidget(ctx);
      const seg = segmentResults(state);
      let text = `Logged #${runNumber}: ${status}${note} — ${params.description}\n`;
      if (base !== null) {
        const rel = relativeDelta(primary, base);
        text += `baseline ${state.metricName}=${formatNum(base, state.metricUnit)} | this=${formatNum(primary, state.metricUnit)}`;
        if (rel !== null) text += ` (${(rel * 100).toFixed(2)}%)`;
        text += "\n";
      }
      if (Object.keys(secondary).length) {
        text += "secondary: " + Object.entries(secondary).map(([k, v]) => `${k}=${formatNum(v)}`).join("  ") + "\n";
      }
      if (gateFailures.length) {
        text += "gates failed:\n";
        for (const f of gateFailures) text += `  - ${JSON.stringify(f)}\n`;
      }
      if (state.confidence !== null) text += `confidence: ${state.confidence.toFixed(2)}x noise floor\n`;
      if (wall !== null) text += `wall: ${wall.toFixed(1)}s\n`;
      if (gitMsg) text += `git: ${gitMsg}\n`;
      if (cleanupMsg) text += `artifacts: ${cleanupMsg}\n`;
      text += `(${seg.length} runs in segment${state.maxExperiments ? ` / ${state.maxExperiments} max` : ""})\n`;
      if (state.maxExperiments !== null && seg.length >= state.maxExperiments) {
        text += `\nMax experiments reached. Stop or qauto_init new segment.\n`;
      } else if (runtime.mode) {
        text += `\nContinue: next idea -> edit candidate -> qauto_run -> qauto_log.\n`;
      }
      return { content: [{ type: "text", text }], details: { experiment: rec, state: cloneState(state), status } };
    },
    renderCall(args, theme) {
      const color = args.status === "keep" ? "success" : args.status === "discard" ? "warning" : "error";
      return new Text(theme.fg("toolTitle", theme.bold("qauto_log ")) + theme.fg(color, args.status) + " " + theme.fg("dim", args.description.slice(0, 50)), 0, 0);
    },
  });

  pi.registerCommand("qauto", {
    description: "Quant autoresearch: on | off | status | clear",
    handler: async (args, ctx) => {
      const sub = (args || "").trim().split(/\s+/)[0]?.toLowerCase() || "status";
      const runtime = getRuntime();
      const { workDir, config } = resolveWorkDir(ctx.cwd);
      if (sub === "on") {
        hydrateState(workDir, runtime, config);
        runtime.mode = true; updateWidget(ctx);
        ctx.ui.notify("qauto mode on", "info");
        pi.sendUserMessage(
          "Quant-autoresearch mode ON. Read .qauto/prompt.md and log tail. Continue the loop with qauto_run/qauto_log. Do not ask permission to continue.",
          { deliverAs: "steer" },
        );
        return;
      }
      if (sub === "off") {
        runtime.mode = false; updateWidget(ctx);
        ctx.ui.notify("qauto mode off (log preserved)", "info");
        return;
      }
      if (sub === "clear") {
        const ok = await ctx.ui.confirm(
          "Clear qauto log?",
          "Delete .qauto/log.jsonl and reset in-memory state? This cannot be undone.",
        );
        if (!ok) {
          ctx.ui.notify("clear cancelled", "info");
          return;
        }
        const logPath = sessionFilePath(workDir, "log");
        try { if (fs.existsSync(logPath)) fs.unlinkSync(logPath); } catch { /* ignore */ }
        runtime.state = emptyState();
        runtime.initMaxSet = false;
        runtime.mode = false;
        updateWidget(ctx);
        ctx.ui.notify("qauto log cleared, mode off", "info");
        return;
      }
      hydrateState(workDir, runtime, config);
      const state = runtime.state;
      const seg = segmentResults(state);
      const lines = [
        `mode: ${runtime.mode ? "on" : "off"}`, `workDir: ${workDir}`, `name: ${state.name ?? "(none)"}`,
        `primary: ${state.metricName} (${state.direction})`, `segment: ${state.currentSegment}  runs: ${seg.length}`,
        `baseline: ${baselineMetric(state) ?? "n/a"}  best_kept: ${bestKeptMetric(state) ?? "n/a"}`,
        `gates: ${state.gates.length}`, `gitMode: ${config.gitMode ?? "none"}`, `log: ${sessionFilePath(workDir, "log")}`,
      ];
      if (seg.length) {
        lines.push("recent:");
        for (const r of seg.slice(-5)) lines.push(`  #${r.run} ${r.status} ${formatNum(r.metric)} — ${r.description.slice(0, 50)}`);
      }
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });
}
