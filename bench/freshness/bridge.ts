/**
 * Freshness arms backed by a Python tool (Serena, Aider, mem0, Graphiti, Letta).
 *
 * Each tool runs in its own venv under bench/competitors/py-<tool>/.venv and is
 * driven by a small script in bench/freshness/py/<tool>_bridge.py, over JSON
 * lines on stdin/stdout:
 *   {"op":"store","root","claims"}         -> {"ok":true}
 *   {"op":"serve","root","sha","diff"}      -> {"served":[i...]} | {"texts":{file:text}}
 * `served` is the tool's own verdict (memory tools). `texts` is code the tool
 * showed (live tools); a claim counts as served when that text still states it.
 * `tokens` (optional) is what the tool would have put in the agent's context.
 */
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { claimHolds, type Claim, type FreshnessArm } from "./run.ts";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
export const OLLAMA_URL = process.env.MORTIN_BENCH_OLLAMA ?? "http://127.0.0.1:11434";

// The shell this runs in may carry another tool's ANTHROPIC_BASE_URL (Claude Code's gateway, for one).
// Every Anthropic SDK honours it, so the bench drops it: the API key goes to api.anthropic.com only,
// unless MORTIN_BENCH_ANTHROPIC_BASE_URL names another endpoint on purpose.
if (process.env.MORTIN_BENCH_ANTHROPIC_BASE_URL) process.env.ANTHROPIC_BASE_URL = process.env.MORTIN_BENCH_ANTHROPIC_BASE_URL;
else delete process.env.ANTHROPIC_BASE_URL;
delete process.env.ANTHROPIC_AUTH_TOKEN;

// The key can live in a file outside the repo instead of the environment (never commit it, never print it).
const KEY_FILE = process.env.MORTIN_BENCH_ANTHROPIC_KEY_FILE ?? path.join(os.homedir(), ".mortin-bench", "anthropic-key");
if (!process.env.ANTHROPIC_API_KEY && existsSync(KEY_FILE)) process.env.ANTHROPIC_API_KEY = readFileSync(KEY_FILE, "utf8").trim();

export const venvPython = (tool: string): string =>
  path.join(ROOT, "bench", "competitors", `py-${tool}`, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");

export const pyInstalled = (tool: string): boolean => existsSync(venvPython(tool));

const SOURCE = /\.(ts|tsx|js|jsx|mjs|py|go|rs)$/;
/** Strip the gutter characters repo maps and tool listings put before code. */
const clean = (line: string): string => line.replace(/^[\s│|⋮:.\d]*?(?=\S)/u, "").replace(/^[│|⋮]\s?/u, "");

/** Does code text a tool showed still state the claim? Exactly the ground-truth test (claimHolds), run on the tool's output. */
export function confirmedBy(claim: Claim, text: string): boolean {
  if (!text) return false;
  return claimHolds(claim, text.split(/\r?\n/).map(clean));
}

function gitOut(root: string, args: string[]): string {
  const r = spawnSync("git", ["-C", root, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  return r.status === 0 ? r.stdout : "";
}

/** Source-file diff from `from` to HEAD, capped so a small local model can read it. */
export function commitDiff(root: string, from: string, cap = 12_000): string {
  const files = gitOut(root, ["diff", "--name-only", from, "HEAD"]).split("\n").map((f) => f.trim()).filter((f) => SOURCE.test(f));
  if (files.length === 0) return "";
  const diff = gitOut(root, ["diff", "--unified=2", from, "HEAD", "--", ...files]);
  return diff.length > cap ? `${diff.slice(0, cap)}\n[diff truncated]` : diff;
}

export interface PyArmOptions {
  env?: Record<string, string>;
  /** Seconds to allow a single request (LLM tools are slow on a laptop GPU). */
  timeout?: number;
}

export function pyArm(name: string, tool: string, scratch: string, opts: PyArmOptions = {}): FreshnessArm {
  const script = path.join(ROOT, "bench", "freshness", "py", `${tool}_bridge.py`);
  const home = path.join(scratch, `${tool}-home`);
  let child: ChildProcess | undefined;
  let logFd: number | undefined;
  let buf = "";
  let pending: ((m: Record<string, unknown>) => void) | undefined;
  let claims: readonly Claim[] = [];
  let lastSha = "";
  let tokens = 0;
  let failures = 0;

  const start = (): void => {
    logFd = openSync(path.join(scratch, `${tool}.log`), "a");
    child = spawn(venvPython(tool), ["-I", script, home], {
      cwd: path.dirname(script),
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        PATH: `${path.dirname(venvPython(tool))}${path.delimiter}${process.env.PATH ?? ""}`,
        PYTHONUTF8: "1",
        PYTHONIOENCODING: "utf-8",
        OLLAMA_URL,
        // No tool may phone home from the bench.
        MEM0_TELEMETRY: "False",
        GRAPHITI_TELEMETRY_ENABLED: "false",
        DO_NOT_TRACK: "1",
        ANONYMIZED_TELEMETRY: "False",
        ...opts.env,
      },
      stdio: ["pipe", "pipe", logFd],
      windowsHide: true,
    });
    child.stdout!.setEncoding("utf8");
    child.stdout!.on("data", (chunk: string) => {
      buf += chunk;
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line.startsWith("{")) continue;
        const done = pending;
        pending = undefined;
        done?.(JSON.parse(line));
      }
    });
  };

  const request = (msg: Record<string, unknown>): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${name}: ${msg.op} timed out`)), (opts.timeout ?? 1800) * 1000);
      pending = (m) => {
        clearTimeout(timer);
        if (typeof m.error === "string") reject(new Error(`${name}: ${m.error}`));
        else resolve(m);
      };
      child!.stdin!.write(JSON.stringify(msg) + "\n");
    });

  return {
    name,
    diagnostics: () => ({ context_tokens: tokens, failed_requests: failures }),
    processMatch: new RegExp(`py-${tool}|${tool}_bridge`, "i"),
    storage: () => [home],
    async store(c, root) {
      claims = c;
      start();
      lastSha = gitOut(root, ["rev-parse", "HEAD"]).trim();
      await request({ op: "store", root, claims });
    },
    async serve(root) {
      const sha = gitOut(root, ["rev-parse", "HEAD"]).trim();
      const diff = lastSha && lastSha !== sha ? commitDiff(root, lastSha) : "";
      lastSha = sha;
      let res: Record<string, unknown>;
      try {
        res = await request({ op: "serve", root, sha, diff });
      } catch (e) {
        // A failed update counts against the tool only as far as it leaves memory as it was.
        failures++;
        process.stderr.write(`${(e as Error).message.slice(0, 300)}\n`);
        res = await request({ op: "serve", root, sha, diff: "" });
      }
      tokens += Number(res.tokens ?? 0);
      if (Array.isArray(res.served)) return new Set(res.served as number[]);
      const texts = (res.texts ?? {}) as Record<string, string>;
      const served = new Set<number>();
      claims.forEach((c, i) => {
        if (confirmedBy(c, texts[c.file] ?? "")) served.add(i);
      });
      return served;
    },
    close() {
      child?.stdin?.end();
      // Windows does not kill grandchildren (Serena's language server, for one): kill the tree.
      if (child?.pid && process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child?.kill();
      if (logFd !== undefined) closeSync(logFd);
    },
  };
}
