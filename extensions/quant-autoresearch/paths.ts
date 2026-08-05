/**
 * Session paths for quant-autoresearch.
 * Everything lives under `.qauto/` at the experiment working directory.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export const QAUTO_DIR = ".qauto";

export type SessionFileKind =
  | "log"
  | "prompt"
  | "ideas"
  | "checks"
  | "measure"
  | "config";

const NAMES: Record<SessionFileKind, string> = {
  log: "log.jsonl",
  prompt: "prompt.md",
  ideas: "ideas.md",
  checks: "checks.sh",
  measure: "measure.sh",
  config: "config.json",
};

export function qautoRoot(workDir: string): string {
  return path.join(workDir, QAUTO_DIR);
}

export function sessionFilePath(workDir: string, kind: SessionFileKind): string {
  return path.join(workDir, QAUTO_DIR, NAMES[kind]);
}

export function ensureParentDir(filePath: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

export function ensureQautoDir(workDir: string): void {
  fs.mkdirSync(qautoRoot(workDir), { recursive: true });
}
