/**
 * Session state + jsonl persistence for quant-autoresearch.
 */

import * as fs from "node:fs";
import { ensureParentDir, sessionFilePath } from "./paths.ts";
import { computeConfidence, isBetter, type ConfidenceInput } from "./metrics.ts";
import { normalizeGates, type GateSpec } from "./gates.ts";

export type RunStatus = "keep" | "discard" | "crash" | "gate_failed" | "checks_failed";

export interface RunRecord {
  run: number;
  segment: number;
  status: RunStatus;
  metric: number;
  metrics: Record<string, number>;
  description: string;
  timestamp: number;
  confidence: number | null;
  candidate_id?: string;
  artifact_dir?: string;
  commit?: string;
  asi?: Record<string, unknown>;
  gate_failures?: unknown[];
}

export interface SessionState {
  name: string | null;
  metricName: string;
  metricUnit: string;
  direction: "lower" | "higher";
  currentSegment: number;
  results: RunRecord[];
  secondaryNames: string[];
  maxExperiments: number | null;
  confidence: number | null;
  gates: GateSpec[];
}

export type GitMode = "none" | "scope";
/** keep_best_only is accepted as an alias of on_discard (best kept artifacts are never passed as discard paths). */
export type ArtifactCleanup = "never" | "on_discard" | "keep_best_only";

export interface QautoConfig {
  workingDir?: string;
  maxIterations?: number;
  defaultTimeoutSeconds?: number;
  checksTimeoutSeconds?: number;
  gitMode?: GitMode;
  scopeGlobs?: string[];
  gates?: GateSpec[];
  artifactCleanup?: ArtifactCleanup;
  /** Relative path under workDir for active candidate snapshot on log. */
  candidatePath?: string;
}

export function emptyState(): SessionState {
  return {
    name: null,
    metricName: "metric",
    metricUnit: "",
    direction: "lower",
    currentSegment: 0,
    results: [],
    secondaryNames: [],
    maxExperiments: null,
    confidence: null,
    gates: [],
  };
}

export function readConfigFile(configPath: string): QautoConfig {
  try {
    if (!fs.existsSync(configPath)) return {};
    const raw = JSON.parse(fs.readFileSync(configPath, "utf-8")) as Record<string, unknown>;
    const cfg: QautoConfig = {};
    if (typeof raw.workingDir === "string") cfg.workingDir = raw.workingDir;
    if (typeof raw.maxIterations === "number" && raw.maxIterations > 0) {
      cfg.maxIterations = Math.floor(raw.maxIterations);
    }
    if (typeof raw.defaultTimeoutSeconds === "number" && raw.defaultTimeoutSeconds > 0) {
      cfg.defaultTimeoutSeconds = Math.floor(raw.defaultTimeoutSeconds);
    }
    if (typeof raw.checksTimeoutSeconds === "number" && raw.checksTimeoutSeconds > 0) {
      cfg.checksTimeoutSeconds = Math.floor(raw.checksTimeoutSeconds);
    }
    if (raw.gitMode === "none" || raw.gitMode === "scope") cfg.gitMode = raw.gitMode;
    if (Array.isArray(raw.scopeGlobs)) {
      cfg.scopeGlobs = raw.scopeGlobs.filter((g): g is string => typeof g === "string");
    }
    cfg.gates = normalizeGates(raw.gates);
    if (
      raw.artifactCleanup === "never" ||
      raw.artifactCleanup === "on_discard" ||
      raw.artifactCleanup === "keep_best_only"
    ) {
      cfg.artifactCleanup = raw.artifactCleanup;
    }
    if (typeof raw.candidatePath === "string") cfg.candidatePath = raw.candidatePath;
    return cfg;
  } catch {
    return {};
  }
}

export function segmentResults(state: SessionState): RunRecord[] {
  return state.results.filter((r) => r.segment === state.currentSegment);
}

/**
 * First usable baseline in the current segment.
 * Skips crash/checks_failed so a failed first run cannot poison baseline-relative gates.
 */
export function baselineRun(state: SessionState): RunRecord | null {
  const cur = segmentResults(state);
  for (const r of cur) {
    if (r.status === "crash" || r.status === "checks_failed") continue;
    if (!Number.isFinite(r.metric)) continue;
    return r;
  }
  return null;
}

export function baselineMetric(state: SessionState): number | null {
  const b = baselineRun(state);
  return b && Number.isFinite(b.metric) ? b.metric : null;
}

export function baselineMetricsMap(state: SessionState): Record<string, number> {
  const b = baselineRun(state);
  if (!b) return {};
  return { [state.metricName]: b.metric, ...b.metrics };
}

export function bestKeptMetric(state: SessionState): number | null {
  let best: number | null = null;
  for (const r of segmentResults(state)) {
    if (r.status !== "keep" || !Number.isFinite(r.metric)) continue;
    if (best === null || isBetter(r.metric, best, state.direction)) best = r.metric;
  }
  return best;
}

/** True when the current segment has no usable baseline yet. */
export function needsBaseline(state: SessionState): boolean {
  return baselineRun(state) === null;
}

export function refreshConfidence(state: SessionState): number | null {
  const cur = segmentResults(state);
  const input: ConfidenceInput = {
    metrics: cur.map((r) => r.metric),
    baseline: baselineMetric(state),
    bestKept: bestKeptMetric(state),
  };
  state.confidence = computeConfidence(input);
  return state.confidence;
}

export function appendJsonl(workDir: string, entry: Record<string, unknown>): void {
  const p = sessionFilePath(workDir, "log");
  ensureParentDir(p);
  fs.appendFileSync(p, `${JSON.stringify(entry)}\n`, "utf-8");
}

export function loadStateFromJsonl(workDir: string): SessionState {
  const state = emptyState();
  const p = sessionFilePath(workDir, "log");
  if (!fs.existsSync(p)) return state;

  const text = fs.readFileSync(p, "utf-8");
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }

    if (obj.type === "config") {
      // New config after any runs starts a new segment.
      if (state.results.length > 0) {
        const maxSeg = state.results.reduce((m, r) => Math.max(m, r.segment), 0);
        state.currentSegment = maxSeg + 1;
        state.secondaryNames = [];
      }
      if (typeof obj.name === "string") state.name = obj.name;
      if (typeof obj.metricName === "string") state.metricName = obj.metricName;
      if (typeof obj.metricUnit === "string") state.metricUnit = obj.metricUnit;
      if (obj.direction === "higher" || obj.direction === "lower") state.direction = obj.direction;
      if (Array.isArray(obj.gates)) state.gates = normalizeGates(obj.gates);
      if (typeof obj.maxExperiments === "number") state.maxExperiments = obj.maxExperiments;
      continue;
    }

    if (typeof obj.run !== "number") continue;
    const status = normalizeStatus(obj.status);
    const metrics =
      obj.metrics && typeof obj.metrics === "object" && !Array.isArray(obj.metrics)
        ? numberMap(obj.metrics as Record<string, unknown>)
        : {};
    for (const k of Object.keys(metrics)) {
      if (!state.secondaryNames.includes(k)) state.secondaryNames.push(k);
    }
    const rec: RunRecord = {
      run: obj.run,
      segment: typeof obj.segment === "number" ? obj.segment : state.currentSegment,
      status,
      metric: typeof obj.metric === "number" ? obj.metric : 0,
      metrics,
      description: typeof obj.description === "string" ? obj.description : "",
      timestamp: typeof obj.timestamp === "number" ? obj.timestamp : 0,
      confidence: typeof obj.confidence === "number" ? obj.confidence : null,
    };
    if (typeof obj.candidate_id === "string") rec.candidate_id = obj.candidate_id;
    if (typeof obj.artifact_dir === "string") rec.artifact_dir = obj.artifact_dir;
    if (typeof obj.commit === "string") rec.commit = obj.commit;
    if (obj.asi && typeof obj.asi === "object") rec.asi = obj.asi as Record<string, unknown>;
    if (Array.isArray(obj.gate_failures)) rec.gate_failures = obj.gate_failures;
    state.results.push(rec);
  }
  if (state.results.length > 0) {
    state.currentSegment = state.results.reduce((m, r) => Math.max(m, r.segment), 0);
  }
  refreshConfidence(state);
  return state;
}

function normalizeStatus(v: unknown): RunStatus {
  if (v === "discard" || v === "crash" || v === "gate_failed" || v === "checks_failed") return v;
  return "keep";
}

function numberMap(obj: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

export function cloneState(state: SessionState): SessionState {
  return {
    ...state,
    results: state.results.map((r) => ({ ...r, metrics: { ...r.metrics } })),
    secondaryNames: [...state.secondaryNames],
    gates: state.gates.map((g) => ({ ...g })),
  };
}


/** Apply config file overlays without clobbering an already-init'd maxExperiments unless config is the only source. */
export function applyConfigOverlays(state: SessionState, config: QautoConfig, opts?: { preferConfigMax?: boolean }): void {
  if (config.gates && config.gates.length > 0 && state.gates.length === 0) {
    state.gates = config.gates;
  }
  if (config.maxIterations) {
    if (opts?.preferConfigMax || state.maxExperiments === null) {
      state.maxExperiments = config.maxIterations;
    }
  }
}
