import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const url = pathToFileURL(path.join(__dirname, "../extensions/quant-autoresearch/state.ts")).href;
const { appendJsonl, loadStateFromJsonl, baselineMetric, needsBaseline } = await import(url);

test("crash first run is not baseline", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qauto-"));
  fs.mkdirSync(path.join(dir, ".qauto"));
  appendJsonl(dir, { type: "config", name: "t", metricName: "kld", direction: "lower" });
  appendJsonl(dir, {
    run: 1, segment: 0, status: "crash", metric: 0, metrics: {}, description: "boom", timestamp: 1, confidence: null,
  });
  appendJsonl(dir, {
    run: 2, segment: 0, status: "keep", metric: 0.2, metrics: { quant_ok: 1 }, description: "ok", timestamp: 2, confidence: null,
  });
  const st = loadStateFromJsonl(dir);
  assert.equal(needsBaseline(st), false);
  assert.equal(baselineMetric(st), 0.2);
});
