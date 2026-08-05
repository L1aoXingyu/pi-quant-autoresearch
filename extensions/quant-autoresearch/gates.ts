/**
 * Hard quality gates for quant experiments.
 *
 * Gates are evaluated on the full metric map (primary + secondary).
 * A failing gate forces status gate_failed — agent cannot keep.
 */

export type GateOp = "<" | "<=" | ">" | ">=" | "==" | "!=";

export interface GateSpec {
  /** Metric name present in METRIC output or log metrics. */
  metric: string;
  op: GateOp;
  /** Absolute threshold. Mutually exclusive with ref. */
  value?: number;
  /**
   * Compare against a reference metric from baseline run.
   * "baseline" = same metric name on baseline run.
   * Any other string = that metric name on the current run (cross-metric).
   * With ref:"baseline", optional factor multiplies the baseline value.
   */
  ref?: "baseline" | string;
  /** Multiplier applied to baseline ref (default 1). E.g. 1.01 = allow +1%. */
  factor?: number;
  /** Human label for failures. */
  name?: string;
}

export interface GateContext {
  metrics: Record<string, number>;
  /** Metrics from the first run in the current segment (baseline). */
  baselineMetrics: Record<string, number>;
}

export interface GateFailure {
  gate: string;
  metric: string;
  actual: number | null;
  expected: string;
  message: string;
}

export interface GateResult {
  ok: boolean;
  failures: GateFailure[];
}

function resolveThreshold(gate: GateSpec, ctx: GateContext): { ok: true; threshold: number } | { ok: false; reason: string } {
  if (typeof gate.value === "number" && Number.isFinite(gate.value)) {
    return { ok: true, threshold: gate.value };
  }
  if (gate.ref === "baseline") {
    const base = ctx.baselineMetrics[gate.metric];
    if (typeof base !== "number" || !Number.isFinite(base)) {
      return { ok: false, reason: `baseline missing metric '${gate.metric}'` };
    }
    const factor = typeof gate.factor === "number" && Number.isFinite(gate.factor) ? gate.factor : 1;
    return { ok: true, threshold: base * factor };
  }
  if (typeof gate.ref === "string" && gate.ref.length > 0) {
    const refVal = ctx.metrics[gate.ref];
    if (typeof refVal !== "number" || !Number.isFinite(refVal)) {
      return { ok: false, reason: `ref metric '${gate.ref}' missing on current run` };
    }
    const factor = typeof gate.factor === "number" && Number.isFinite(gate.factor) ? gate.factor : 1;
    return { ok: true, threshold: refVal * factor };
  }
  return { ok: false, reason: "gate needs value or ref" };
}

function compare(op: GateOp, actual: number, threshold: number): boolean {
  switch (op) {
    case "<":
      return actual < threshold;
    case "<=":
      return actual <= threshold;
    case ">":
      return actual > threshold;
    case ">=":
      return actual >= threshold;
    case "==":
      return actual === threshold;
    case "!=":
      return actual !== threshold;
    default:
      return false;
  }
}

export function evaluateGates(gates: GateSpec[] | undefined, ctx: GateContext): GateResult {
  if (!gates || gates.length === 0) return { ok: true, failures: [] };

  const failures: GateFailure[] = [];
  for (const gate of gates) {
    if (!gate || typeof gate.metric !== "string" || !gate.metric) continue;
    const label = gate.name || `${gate.metric} ${gate.op} ...`;
    const actual = ctx.metrics[gate.metric];
    if (typeof actual !== "number" || !Number.isFinite(actual)) {
      failures.push({
        gate: label,
        metric: gate.metric,
        actual: null,
        expected: describeExpected(gate),
        message: `metric '${gate.metric}' missing from run output`,
      });
      continue;
    }
    const thr = resolveThreshold(gate, ctx);
    if (!thr.ok) {
      failures.push({
        gate: label,
        metric: gate.metric,
        actual,
        expected: describeExpected(gate),
        message: thr.reason,
      });
      continue;
    }
    if (!compare(gate.op, actual, thr.threshold)) {
      failures.push({
        gate: label,
        metric: gate.metric,
        actual,
        expected: `${gate.op} ${thr.threshold}`,
        message: `${gate.metric}=${actual} failed ${gate.op} ${thr.threshold}`,
      });
    }
  }
  return { ok: failures.length === 0, failures };
}

function describeExpected(gate: GateSpec): string {
  if (typeof gate.value === "number") return `${gate.op} ${gate.value}`;
  if (gate.ref === "baseline") {
    const f = gate.factor ?? 1;
    return `${gate.op} baseline(${gate.metric})*${f}`;
  }
  if (gate.ref) return `${gate.op} ref(${gate.ref})*${gate.factor ?? 1}`;
  return gate.op;
}

/** Lightweight validation when loading config. */
export function normalizeGates(raw: unknown): GateSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: GateSpec[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const g = item as Record<string, unknown>;
    if (typeof g.metric !== "string" || typeof g.op !== "string") continue;
    const op = g.op as GateOp;
    if (!["<", "<=", ">", ">=", "==", "!="].includes(op)) continue;
    const spec: GateSpec = { metric: g.metric, op };
    if (typeof g.value === "number") spec.value = g.value;
    if (g.ref === "baseline" || typeof g.ref === "string") spec.ref = g.ref as GateSpec["ref"];
    if (typeof g.factor === "number") spec.factor = g.factor;
    if (typeof g.name === "string") spec.name = g.name;
    if (spec.value === undefined && spec.ref === undefined) continue;
    out.push(spec);
  }
  return out;
}
