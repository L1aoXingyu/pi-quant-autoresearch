import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const url = pathToFileURL(path.join(__dirname, "../extensions/quant-autoresearch/metrics.ts")).href;
const { isMeasureCommand, resolveTimeoutSec } = await import(url);

test("measure guard allows env prefixes", () => {
  assert.equal(isMeasureCommand("bash .qauto/measure.sh", [".qauto/measure.sh"]), true);
  assert.equal(
    isMeasureCommand("CUDA_VISIBLE_DEVICES=0 bash .qauto/measure.sh", [".qauto/measure.sh"]),
    true,
  );
  assert.equal(isMeasureCommand("python train.py", [".qauto/measure.sh"]), false);
});

test("resolveTimeoutSec rejects non-positive", () => {
  assert.equal(resolveTimeoutSec(undefined, 100), 100);
  assert.equal(resolveTimeoutSec(0, 100), 100);
  assert.equal(resolveTimeoutSec(-5, 100), 100);
  assert.equal(resolveTimeoutSec(12.9, 100), 12);
});
