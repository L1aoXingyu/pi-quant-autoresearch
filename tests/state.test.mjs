import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stateUrl = pathToFileURL(path.join(__dirname, "../extensions/quant-autoresearch/state.ts")).href;
const {
  appendJsonl,
  loadStateFromJsonl,
  baselineMetric,
  bestKeptMetric,
  emptyState,
} = await import(stateUrl);

test("jsonl roundtrip", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qauto-"));
  fs.mkdirSync(path.join(dir, ".qauto"));
  appendJsonl(dir, {
    type: "config",
    name: "t",
    metricName: "kld",
    metricUnit: "",
    direction: "lower",
    gates: [],
  });
  appendJsonl(dir, {
    run: 1,
    segment: 0,
    status: "keep",
    metric: 0.1,
    metrics: { quant_ok: 1 },
    description: "baseline",
    timestamp: 1,
    confidence: null,
  });
  appendJsonl(dir, {
    run: 2,
    segment: 0,
    status: "keep",
    metric: 0.08,
    metrics: { quant_ok: 1 },
    description: "better",
    timestamp: 2,
    confidence: null,
  });
  const st = loadStateFromJsonl(dir);
  assert.equal(st.name, "t");
  assert.equal(st.metricName, "kld");
  assert.equal(st.results.length, 2);
  assert.equal(baselineMetric(st), 0.1);
  assert.equal(bestKeptMetric(st), 0.08);
});

test("empty state", () => {
  const s = emptyState();
  assert.equal(s.results.length, 0);
  assert.equal(s.direction, "lower");
});
