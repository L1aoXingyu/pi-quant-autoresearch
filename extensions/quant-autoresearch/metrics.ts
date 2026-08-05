/**
 * METRIC line parsing and confidence scoring for quant-autoresearch.
 */

export const METRIC_LINE_PREFIX = "METRIC";

const DENIED = new Set(["__proto__", "constructor", "prototype"]);

/** True for finite numbers including 0 and negatives (valid KLD can be 0). */
export function isValidMetric(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

/** Parse `METRIC name=value` lines from command output. */
export function parseMetricLines(output: string): Map<string, number> {
  const metrics = new Map<string, number>();
  const regex = new RegExp(`^${METRIC_LINE_PREFIX}\\s+([\\w.µ+-]+)=(\\S+)\\s*$`, "gm");
  let m: RegExpExecArray | null;
  while ((m = regex.exec(output)) !== null) {
    const name = m[1];
    if (DENIED.has(name)) continue;
    const value = Number(m[2]);
    if (!isValidMetric(value)) continue;
    metrics.set(name, value);
  }
  return metrics;
}

export function mapToRecord(map: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of map) out[k] = v;
  return out;
}

export function isBetter(
  current: number,
  best: number,
  direction: "lower" | "higher",
): boolean {
  return direction === "lower" ? current < best : current > best;
}

export function isImprovedOrEqual(
  current: number,
  baseline: number,
  direction: "lower" | "higher",
): boolean {
  return direction === "lower" ? current <= baseline : current >= baseline;
}

function sortedMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

export interface ConfidenceInput {
  metrics: number[];
  baseline: number | null;
  bestKept: number | null;
}

/**
 * Confidence = |best_kept - baseline| / MAD(all finite metrics).
 * null when <3 points or MAD is 0.
 */
export function computeConfidence(input: ConfidenceInput): number | null {
  const values = input.metrics.filter((v) => isValidMetric(v));
  if (values.length < 3) return null;
  if (input.baseline === null || input.bestKept === null) return null;
  if (input.bestKept === input.baseline) return null;

  const median = sortedMedian(values);
  const mad = sortedMedian(values.map((v) => Math.abs(v - median)));
  if (mad === 0) return null;
  return Math.abs(input.bestKept - input.baseline) / mad;
}

export function formatNum(value: number, unit = ""): string {
  if (!Number.isFinite(value)) return String(value);
  const abs = Math.abs(value);
  let s: string;
  if (abs !== 0 && (abs >= 1e4 || abs < 1e-3)) s = value.toExponential(4);
  else if (Number.isInteger(value)) s = String(value);
  else s = value.toPrecision(6);
  return unit ? `${s}${unit}` : s;
}

export function relativeDelta(current: number, baseline: number): number | null {
  if (!isValidMetric(current) || !isValidMetric(baseline) || baseline === 0) return null;
  return (current - baseline) / Math.abs(baseline);
}

/**
 * Allow measure commands that ultimately invoke .qauto/measure.sh,
 * including env prefixes and absolute paths.
 */
export function isMeasureCommand(command: string, measureRelPaths: string[]): boolean {
  const c = command.trim();
  if (!c) return false;
  // Reject obvious unrelated commands
  const lowered = c.toLowerCase();
  if (lowered.includes("rm -rf") && !lowered.includes("measure.sh")) return false;

  for (const rel of measureRelPaths) {
    const variants = new Set([
      rel,
      `./${rel}`,
      rel.replace(/^\.\//, ""),
    ]);
    for (const v of variants) {
      if (
        c === `bash ${v}` ||
        c === `bash ${v}` ||
        c.endsWith(` bash ${v}`) ||
        c.includes(`bash ${v} `) ||
        c.includes(`bash ${v}\n`) ||
        c === v ||
        c.endsWith(` ${v}`) ||
        c.includes(`${v} `) ||
        c.includes(`/${pathBasename(v)}`)
      ) {
        // Must still mention measure.sh basename
        if (c.includes("measure.sh")) return true;
      }
    }
  }
  // Fallback: any command that clearly targets measure.sh via bash
  return /(?:^|[\s;|&])(?:bash\s+)?(?:\S*\/)?\.?qauto\/measure\.sh(?:\s|$)/.test(c) ||
    /(?:^|[\s;|&])bash\s+(?:\S*\/)?measure\.sh(?:\s|$)/.test(c);
}

function pathBasename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

/** Resolve positive timeout; non-positive → defaultSec. */
export function resolveTimeoutSec(value: number | undefined, defaultSec: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return defaultSec;
}
