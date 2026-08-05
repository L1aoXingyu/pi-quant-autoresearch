import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const gatesUrl = pathToFileURL(path.join(__dirname, "../extensions/quant-autoresearch/gates.ts")).href;
const { evaluateGates, normalizeGates } = await import(gatesUrl);

test("absolute gate", () => {
  const r = evaluateGates([{ metric: "quant_ok", op: "==", value: 1 }], {
    metrics: { quant_ok: 1 },
    baselineMetrics: {},
  });
  assert.equal(r.ok, true);
});

test("absolute gate fail", () => {
  const r = evaluateGates([{ metric: "quant_ok", op: "==", value: 1 }], {
    metrics: { quant_ok: 0 },
    baselineMetrics: {},
  });
  assert.equal(r.ok, false);
  assert.equal(r.failures.length, 1);
});

test("baseline-relative gate with factor", () => {
  const gates = normalizeGates([
    { metric: "he_kld", op: "<=", ref: "baseline", factor: 1.01 },
  ]);
  const ok = evaluateGates(gates, {
    metrics: { he_kld: 1.005 },
    baselineMetrics: { he_kld: 1.0 },
  });
  assert.equal(ok.ok, true);
  const bad = evaluateGates(gates, {
    metrics: { he_kld: 1.05 },
    baselineMetrics: { he_kld: 1.0 },
  });
  assert.equal(bad.ok, false);
});

test("missing metric fails gate", () => {
  const r = evaluateGates([{ metric: "x", op: "<", value: 1 }], {
    metrics: {},
    baselineMetrics: {},
  });
  assert.equal(r.ok, false);
});
