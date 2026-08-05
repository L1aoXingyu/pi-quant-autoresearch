/**
 * Safe artifact cleanup for quant-autoresearch.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ArtifactCleanup } from "./state.ts";
import type { RunStatus } from "./state.ts";

export function resolveOwnedArtifactDir(
  artifactDir: string,
  workDir: string,
): { ok: true; resolved: string } | { ok: false; reason: string } {
  const work = fs.realpathSync.native ? safeRealpath(workDir) : path.resolve(workDir);
  if (!work) return { ok: false, reason: `workDir missing: ${workDir}` };

  const abs = path.isAbsolute(artifactDir)
    ? path.resolve(artifactDir)
    : path.resolve(workDir, artifactDir);
  const resolved = safeRealpath(abs) ?? abs;

  const workPosix = work.endsWith(path.sep) ? work : work + path.sep;
  // Must be a strict subdirectory of workDir
  if (resolved === work) {
    return { ok: false, reason: "refused cleanup of experiment root" };
  }
  if (!resolved.startsWith(workPosix)) {
    return { ok: false, reason: `refused cleanup outside workDir: ${resolved}` };
  }
  // Never touch session control plane
  const qauto = path.join(work, ".qauto");
  const qautoPosix = qauto.endsWith(path.sep) ? qauto : qauto + path.sep;
  if (resolved === qauto || resolved.startsWith(qautoPosix)) {
    return { ok: false, reason: "refused cleanup under .qauto/" };
  }
  if (resolved.includes(`${path.sep}hf_models${path.sep}`) || resolved.endsWith(`${path.sep}hf_models`)) {
    return { ok: false, reason: `refused cleanup of shared path ${resolved}` };
  }
  // Prefer runs/ or models/ under the experiment root
  const rel = path.relative(work, resolved);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    return { ok: false, reason: `refused cleanup outside workDir: ${resolved}` };
  }
  return { ok: true, resolved };
}

function safeRealpath(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    // Path may not exist yet
    try {
      const parent = path.dirname(p);
      const realParent = fs.realpathSync(parent);
      return path.join(realParent, path.basename(p));
    } catch {
      return null;
    }
  }
}

export async function maybeCleanupArtifact(
  artifactDir: string | undefined,
  status: RunStatus,
  cleanup: ArtifactCleanup | undefined,
  workDir: string,
): Promise<string | null> {
  if (!artifactDir || !cleanup || cleanup === "never" || status === "keep") return null;
  // keep_best_only: alias of on_discard — callers only pass discard paths
  if (cleanup !== "on_discard" && cleanup !== "keep_best_only") return null;
  if (!["discard", "crash", "gate_failed", "checks_failed"].includes(status)) return null;

  const check = resolveOwnedArtifactDir(artifactDir, workDir);
  if (!check.ok) return check.reason;
  try {
    if (!fs.existsSync(check.resolved)) return null;
    await fs.promises.rm(check.resolved, { recursive: true, force: true });
    return `removed artifact_dir ${check.resolved}`;
  } catch (e) {
    return `cleanup failed: ${e instanceof Error ? e.message : String(e)}`;
  }
}
