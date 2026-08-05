import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const url = pathToFileURL(path.join(__dirname, "../extensions/quant-autoresearch/cleanup.ts")).href;
const { resolveOwnedArtifactDir, maybeCleanupArtifact } = await import(url);

test("refuse experiment root and .qauto", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "qauto-work-"));
  fs.mkdirSync(path.join(work, ".qauto"));
  assert.equal(resolveOwnedArtifactDir(work, work).ok, false);
  assert.equal(resolveOwnedArtifactDir(path.join(work, ".qauto"), work).ok, false);
  assert.equal(resolveOwnedArtifactDir(path.join(work, ".qauto", "x"), work).ok, false);
});

test("allow runs subdir and cleanup on discard", async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "qauto-work-"));
  const art = path.join(work, "runs", "r1");
  fs.mkdirSync(art, { recursive: true });
  fs.writeFileSync(path.join(art, "f"), "x");
  const check = resolveOwnedArtifactDir(art, work);
  assert.equal(check.ok, true);
  const msg = await maybeCleanupArtifact(art, "discard", "on_discard", work);
  assert.ok(msg && msg.includes("removed"));
  assert.equal(fs.existsSync(art), false);
});

test("refuse outside workDir", () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "qauto-work-"));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "qauto-out-"));
  assert.equal(resolveOwnedArtifactDir(outside, work).ok, false);
});
