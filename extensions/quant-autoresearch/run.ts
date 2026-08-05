/**
 * Process runner for long quant measure jobs.
 */

import { spawn } from "node:child_process";
import { createWriteStream, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";

export interface RunCommandResult {
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  durationSeconds: number;
  output: string;
  fullOutputPath?: string;
  totalBytes: number;
}

function killTree(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // ignore
    }
  }
}

/**
 * Run a shell command with streaming capture.
 * Keeps a rolling tail in memory; spills full output to a temp file when large.
 */
export async function runCommand(
  command: string,
  opts: {
    cwd: string;
    timeoutMs: number;
    signal?: AbortSignal;
    onTick?: (info: { elapsedMs: number; tail: string }) => void;
    maxTailBytes?: number;
  },
): Promise<RunCommandResult> {
  const maxTailBytes = opts.maxTailBytes ?? 64 * 1024;
  const t0 = Date.now();

  return await new Promise<RunCommandResult>((resolve, reject) => {
    let timedOut = false;
    const child = spawn("bash", ["-c", command], {
      cwd: opts.cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });

    const chunks: Buffer[] = [];
    let chunksBytes = 0;
    let totalBytes = 0;
    let tempFilePath: string | undefined;
    let tempStream: ReturnType<typeof createWriteStream> | undefined;

    const handleData = (data: Buffer) => {
      totalBytes += data.length;
      if (totalBytes > maxTailBytes && !tempFilePath) {
        const dir = mkdtempSync(path.join(tmpdir(), "qauto-"));
        tempFilePath = path.join(dir, `out-${randomBytes(4).toString("hex")}.log`);
        tempStream = createWriteStream(tempFilePath);
        for (const c of chunks) tempStream.write(c);
      }
      if (tempStream) tempStream.write(data);

      chunks.push(data);
      chunksBytes += data.length;
      while (chunksBytes > maxTailBytes * 2 && chunks.length > 1) {
        const removed = chunks.shift()!;
        chunksBytes -= removed.length;
      }
    };

    if (child.stdout) child.stdout.on("data", handleData);
    if (child.stderr) child.stderr.on("data", handleData);

    const tick = setInterval(() => {
      if (!opts.onTick) return;
      const tail = Buffer.concat(chunks).toString("utf-8");
      opts.onTick({ elapsedMs: Date.now() - t0, tail: tail.slice(-4000) });
    }, 1000);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    if (opts.timeoutMs > 0) {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        if (child.pid) killTree(child.pid);
      }, opts.timeoutMs);
    }

    const onAbort = () => {
      if (child.pid) killTree(child.pid);
      else child.kill();
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    child.on("error", (err) => {
      clearInterval(tick);
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
      if (tempStream) tempStream.end();
      reject(err);
    });

    child.on("close", (code) => {
      clearInterval(tick);
      if (timeoutHandle) clearTimeout(timeoutHandle);
      if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
      if (tempStream) tempStream.end();

      const durationSeconds = (Date.now() - t0) / 1000;
      const output = Buffer.concat(chunks).toString("utf-8");
      if (opts.signal?.aborted) {
        resolve({
          exitCode: code,
          timedOut: false,
          aborted: true,
          durationSeconds,
          output,
          fullOutputPath: tempFilePath,
          totalBytes,
        });
        return;
      }
      resolve({
        exitCode: code,
        timedOut,
        aborted: false,
        durationSeconds,
        output,
        fullOutputPath: tempFilePath,
        totalBytes,
      });
    });
  });
}

export async function runChecks(
  checksPath: string,
  opts: { cwd: string; timeoutMs: number; signal?: AbortSignal },
): Promise<{ pass: boolean; timedOut: boolean; output: string; durationSeconds: number }> {
  const result = await runCommand(`bash ${JSON.stringify(checksPath)}`, {
    cwd: opts.cwd,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
    maxTailBytes: 32 * 1024,
  });
  const tail = result.output.split("\n").slice(-80).join("\n");
  return {
    pass: result.exitCode === 0 && !result.timedOut && !result.aborted,
    timedOut: result.timedOut,
    output: tail,
    durationSeconds: result.durationSeconds,
  };
}
