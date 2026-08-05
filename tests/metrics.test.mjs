import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const metricsUrl = pathToFileURL(path.join(__dirname, "../extensions/quant-autoresearch/metrics.ts")).href;

// Load TS via experimental strip types
const {
  parseMetricLines,
  isBetter,
  computeConfidence,
  relativeDelta,
  mapToRecord,
} = await import(metricsUrl);

test("parseMetricLines reads METRIC lines", () => {
  const out = parseMetricLines("foo\nMETRIC pooled_kld=0.05\nMETRIC quant_ok=1\nnope\n");
  assert.equal(out.get("pooled_kld"), 0.05);
  assert.equal(out.get("quant_ok"), 1);
  assert.equal(out.size, 2);
});

test("parseMetricLines ignores non-finite", () => {
  const out = parseMetricLines("METRIC x=NaN\nMETRIC y=1.5\n");
  assert.equal(out.has("x"), false);
  assert.equal(out.get("y"), 1.5);
});

test("isBetter lower/higher", () => {
  assert.equal(isBetter(1, 2, "lower"), true);
  assert.equal(isBetter(3, 2, "lower"), false);
  assert.equal(isBetter(3, 2, "higher"), true);
});

test("computeConfidence needs 3 points", () => {
  assert.equal(computeConfidence({ metrics: [1, 2], baseline: 2, bestKept: 1 }), null);
  const c = computeConfidence({ metrics: [1.0, 1.1, 0.8, 1.05], baseline: 1.1, bestKept: 0.8 });
  assert.ok(c !== null && c > 0);
});

test("relativeDelta", () => {
  assert.ok(Math.abs(relativeDelta(0.9, 1.0) - (-0.1)) < 1e-12);
  assert.equal(relativeDelta(1, 0), null);
});

test("mapToRecord", () => {
  const m = parseMetricLines("METRIC a=1\nMETRIC b=2\n");
  assert.deepEqual(mapToRecord(m), { a: 1, b: 2 });
});
