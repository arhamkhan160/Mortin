/**
 * Evaluation 1a (docs/eval-plan.md, H1): does memory stay true while code moves?
 *
 * For each window of a real git history: generate mechanically checkable
 * claims at the first commit, store them in every arm, then step through the
 * next commits. At each step every arm serves the claims it still trusts, and
 * each served claim is scored against the tree at that commit.
 *
 * Usage: node bench/freshness/run.ts --repo <path> [--repo <path>...]
 *          [--windows 4] [--steps 8] [--claims 120] [--out <file.json>]
 *          [--arms mortin-full,notes,serena,...]  (default: every installed arm)
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findDefinitions, symbolExists, symbolRangeAtLine } from "../../src/core/anchor.ts";
import { openVault, type Db } from "../../src/core/db.ts";
import { getDrawer } from "../../src/core/drawers.ts";
import { checkDrawer, readFileLines, type DiffCache, type FileStat, type StatCache } from "../../src/core/verify.ts";
import { DEFAULT_CONFIG, mergeConfig } from "../../src/plugin/config.ts";
import { rememberTool } from "../../src/tools/remember.ts";
import { bootstrap, ratioOfSums, type Interval } from "../stats.ts";
import { memorixArm, memorixInstalled } from "./memorix.ts";
import { agentmemoryArm, agentmemoryInstalled } from "./agentmemory.ts";
import { ResourceSampler, diskBytes } from "./resources.ts";
import { pyArm, pyInstalled } from "./bridge.ts";
import { clineArm, clineInstalled } from "./cline.ts";

export type ClaimKind = "sig" | "const" | "exists";

export interface Claim {
  kind: ClaimKind;
  file: string;
  name: string;
  /** Signature text or literal value; empty for `exists`. */
  value: string;
  line_start: number;
  line_end: number;
  text: string;
}

const SOURCE_RE = /\.(ts|tsx|js|jsx|mjs|py|go|rs)$/;
export const CONST_RE =
  /^\s*(?:export\s+)?(?:(?:const|let|var|final|static|readonly|public|private)\s+)*([A-Z][A-Z0-9_]{2,})\s*(?::\s*[\w<>[\]]+\s*)?=\s*(-?\d+(?:\.\d+)?|"[^"\n]*"|'[^'\n]*'|true|false|True|False)\s*;?\s*$/;

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();

/** Claims an agent could plausibly hold about a file, each checkable later. */
export function claimsFromFile(file: string, lines: readonly string[], cap = 8): Claim[] {
  const out: Claim[] = [];
  for (const def of findDefinitions(lines)) {
    if (out.length >= cap) break;
    const sig = norm(lines[def.line - 1]!).slice(0, 110);
    out.push({
      kind: "sig",
      file,
      name: def.symbol,
      value: sig,
      line_start: def.line,
      line_end: def.line,
      text: `${def.symbol} is declared as: ${sig}`,
    });
    const body = symbolRangeAtLine(lines, def.line) ?? { start: def.line, end: def.line };
    out.push({
      kind: "exists",
      file,
      name: def.symbol,
      value: "",
      line_start: body.start,
      line_end: body.end,
      text: `${def.symbol} is defined in ${path.posix.basename(file)}`,
    });
  }
  lines.forEach((line, i) => {
    const m = CONST_RE.exec(line);
    if (m && out.length < cap * 2) {
      out.push({ kind: "const", file, name: m[1]!, value: m[2]!, line_start: i + 1, line_end: i + 1, text: `${m[1]} is ${m[2]}` });
    }
  });
  return out;
}

/** Ground truth at a commit: `lines` is the file then, or null if it is gone. */
export function claimHolds(claim: Claim, lines: readonly string[] | null): boolean {
  if (!lines) return false;
  if (claim.kind === "exists") return symbolExists(lines, claim.name);
  if (claim.kind === "sig") {
    return findDefinitions(lines).some((d) => d.symbol === claim.name && norm(lines[d.line - 1]!).slice(0, 110) === claim.value);
  }
  return lines.some((line) => {
    const m = CONST_RE.exec(line);
    return m !== null && m[1] === claim.name && m[2] === claim.value;
  });
}

export interface Tally {
  served_true: number;
  served_false: number;
  withheld_true: number;
  withheld_false: number;
}

const emptyTally = (): Tally => ({ served_true: 0, served_false: 0, withheld_true: 0, withheld_false: 0 });

/**
 * One memory system under test. `serve` returns the indexes of the stored
 * claims it would present as trustworthy at the current tree.
 */
export interface FreshnessArm {
  name: string;
  store(claims: readonly Claim[], root: string): Promise<void>;
  serve(root: string): Promise<Set<number>>;
  close(): void;
  /** Arm-specific counts worth reporting (e.g. memories a tool could not bind). */
  diagnostics?(): Record<string, number>;
  /** Why claim `i` is withheld, for MORTIN_BENCH_DEBUG logs. */
  explain?(i: number): string;
  /** Command lines of the arm's own processes, for the RAM sampler. Unset: runs inside the bench process. */
  processMatch?: RegExp;
  /** Where the arm keeps its memory on disk, measured at the end of the window. */
  storage?(): string[];
}

/** Plain notes: whatever was written down is served forever (also models `mortin-nofp`). */
export function notesArm(name: string): FreshnessArm {
  let n = 0;
  let bytes = 0;
  return {
    name,
    diagnostics: () => ({ notes_bytes: bytes }),
    async store(claims) {
      n = claims.length;
      bytes = Buffer.byteLength(claims.map((c) => `- ${c.text} (${c.file})`).join("\n"));
    },
    async serve() {
      return new Set(Array.from({ length: n }, (_, i) => i));
    },
    close() {},
  };
}

/** Mortin with fingerprint verification, exactly as the chest checks drawers. */
/**
 * `anchor: "definition"` stores an existence claim as `kind: "exists"`: anchored to its
 * definition line and checked by symbol lookup. `"body"` anchors it to the whole symbol body,
 * so any edit inside the body marks it stale: kept as its own arm to show the difference.
 */
export function mortinArm(vaultFile: string, anchor: "definition" | "body" = "definition"): FreshnessArm {
  let db: Db | null = null;
  const ids: (string | null)[] = [];
  // One cache per arm, as one plugin process keeps one (§9.2).
  const statCache: StatCache = new Map();
  const why = new Map<number, string>(); // first reason each claim went stale, for MORTIN_BENCH_DEBUG
  return {
    name: anchor === "body" ? "mortin-body-anchor" : "mortin-full",
    storage: () => [vaultFile, `${vaultFile}-wal`],
    async store(claims, root) {
      db = (await openVault(vaultFile)).db;
      const config = mergeConfig(DEFAULT_CONFIG, { vault: vaultFile });
      for (const c of claims) {
        try {
          const r = await rememberTool(
            { db, root, config },
            {
              claim: c.text,
              file: c.file,
              symbol: c.kind === "const" ? undefined : c.name,
              line_start: c.line_start,
              line_end: c.kind === "exists" && anchor === "definition" ? c.line_start : c.line_end,
              status: "verified",
              ...(c.kind === "exists" && anchor === "definition" ? { kind: "exists" } : {}),
              task_id: null,
            },
          );
          ids.push(r.id);
        } catch {
          ids.push(null); // claim text rejected by validation: never stored, never served
        }
      }
    },
    explain: (i) => why.get(i) ?? "not stale",
    async serve(root) {
      const served = new Set<number>();
      const prior = new Map(statCache);
      const callStats = new Map<string, FileStat | null>();
      const diffs: DiffCache = new Map();
      for (const [i, id] of ids.entries()) {
        if (!id || !db) continue;
        const drawer = getDrawer(db, id);
        if (!drawer) continue;
        const out = await checkDrawer(db, root, drawer, statCache, callStats, prior, diffs);
        if (out.status === "stale" && !why.has(i)) why.set(i, `${out.reason}: ${out.diff_summary}`);
        const status = getDrawer(db, id)?.status;
        if (status === "verified" || status === "assumed") served.add(i);
      }
      return served;
    },
    close() {
      // Fold the WAL into the vault so disk is the vault's own size.
      db?.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      db?.close();
    },
  };
}

/** Tool processes can hold files for a moment after exit: retry, then warn instead of losing the run. */
function removeTemp(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
  } catch (err) {
    process.stderr.write(`warning: could not remove ${dir}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}\n`);
  }
}

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout;
}

async function fileLines(root: string, file: string): Promise<string[] | null> {
  try {
    return await readFileLines(path.join(root, file));
  } catch {
    return null;
  }
}

export interface ArmCost {
  store_ms: number;
  serve_ms: number;
  serves: number;
  disk_bytes: number;
  /** Tokens of the claim text the arm served, for arms that do not report their own context cost. */
  served_tokens?: number;
}

export interface WindowResult {
  repo: string;
  start: string;
  steps: number;
  files: number;
  claims: number;
  rejected_by_mortin: number;
  arms: Record<string, Tally>;
  diagnostics?: Record<string, Record<string, number>>;
  /** Wall time, disk and peak RAM per arm (RAM keys may also be bench-process and shared:*). */
  cost?: Record<string, ArmCost>;
  peak_rss?: Record<string, number>;
  /** Same tallies split by claim kind, keyed `${arm}/${kind}`. */
  kinds: Record<string, Tally>;
}

/** One window: claims at `start`, scored at each of `steps` later commits. */
export async function runWindow(
  workdir: string,
  repo: string,
  start: string,
  steps: readonly string[],
  maxClaims: number,
  makeArms: (scratch: string) => FreshnessArm[],
  /** Sees what each arm served at each step (the fill bench feeds it to a model). */
  onServe?: (arm: string, sha: string, served: ReadonlySet<number>, claims: readonly Claim[]) => void,
): Promise<WindowResult | null> {
  git(workdir, ["checkout", "-q", "--detach", "--force", start]);
  const end = steps[steps.length - 1]!;
  const touched = git(workdir, ["diff", "--name-only", "--no-renames", start, end])
    .split("\n")
    .map((f) => f.trim())
    .filter((f) => SOURCE_RE.test(f));
  const claims: Claim[] = [];
  let files = 0;
  for (const file of touched) {
    const lines = await fileLines(workdir, file);
    if (!lines) continue;
    files++;
    claims.push(...claimsFromFile(file, lines));
    if (claims.length >= maxClaims) break;
  }
  claims.splice(maxClaims);
  if (claims.length === 0) return null;

  const scratch = mkdtempSync(path.join(os.tmpdir(), "mortin-fresh-"));
  const arms = makeArms(scratch);
  const result: WindowResult = { repo, start, steps: steps.length, files, claims: claims.length, rejected_by_mortin: 0, arms: {}, kinds: {}, cost: {} };
  const sampler =
    process.env.MORTIN_BENCH_NO_RSS === "1"
      ? undefined
      : new ResourceSampler(arms.filter((a) => a.processMatch).map((a) => ({ arm: a.name, match: a.processMatch! })));
  sampler?.start();
  try {
    for (const arm of arms) {
      const t0 = performance.now();
      await arm.store(claims, workdir);
      result.cost![arm.name] = { store_ms: Math.round(performance.now() - t0), serve_ms: 0, serves: 0, disk_bytes: 0 };
      result.arms[arm.name] = emptyTally();
    }
    for (const sha of steps) {
      git(workdir, ["checkout", "-q", "--detach", "--force", sha]);
      const cache = new Map<string, string[] | null>();
      const truth: boolean[] = [];
      for (const c of claims) {
        if (!cache.has(c.file)) cache.set(c.file, await fileLines(workdir, c.file));
        truth.push(claimHolds(c, cache.get(c.file)!));
      }
      for (const arm of arms) {
        const t0 = performance.now();
        const served = await arm.serve(workdir);
        onServe?.(arm.name, sha, served, claims);
        const cost = result.cost![arm.name]!;
        cost.serve_ms += Math.round(performance.now() - t0);
        cost.serves++;
        for (const i of served) cost.served_tokens = (cost.served_tokens ?? 0) + Math.ceil(claims[i]!.text.length / 4);
        if (process.env.MORTIN_BENCH_DEBUG === arm.name) {
          truth.forEach((holds, i) => {
            if (holds !== served.has(i)) {
              const c = claims[i]!;
              process.stderr.write(`${holds ? "withheld" : "SERVED-FALSE"}\t${c.kind}\t${path.basename(repo)}@${sha.slice(0, 7)}\t${c.file}:${c.line_start}\t${c.name}\t${arm.explain?.(i) ?? ""}\n`);
            }
          });
        }
        truth.forEach((holds, i) => {
          const key = `${arm.name}/${claims[i]!.kind}`;
          const k = (result.kinds[key] ??= emptyTally());
          for (const t of [result.arms[arm.name]!, k]) {
            if (served.has(i)) holds ? t.served_true++ : t.served_false++;
            else holds ? t.withheld_true++ : t.withheld_false++;
          }
        });
      }
    }
    result.diagnostics = {};
    for (const arm of arms) {
      if (arm.diagnostics) result.diagnostics[arm.name] = arm.diagnostics();
      result.cost![arm.name]!.disk_bytes = (arm.storage?.() ?? []).reduce((n, p) => n + diskBytes(p), 0);
    }
    if (sampler) result.peak_rss = await sampler.stop();
  } finally {
    for (const arm of arms) arm.close();
    removeTemp(scratch);
  }
  return result;
}

/**
 * Combine runs of different arms over the same windows (same repo and start commit,
 * so the same claims). A window missing from any run is dropped, so every arm is
 * scored on identical claims.
 */
export function mergeWindows(runs: readonly (readonly WindowResult[])[]): WindowResult[] {
  if (runs.length === 0) return [];
  const key = (w: WindowResult): string => `${path.basename(w.repo)}@${w.start}`;
  const maps = runs.map((r) => new Map(r.map((w) => [key(w), w])));
  return runs[0]!
    .filter((w) => maps.every((m) => m.has(key(w))))
    .map((w) => {
      const parts = maps.map((m) => m.get(key(w))!);
      for (const p of parts) if (p.claims !== w.claims) throw new Error(`window ${key(w)}: claim counts differ (${p.claims} vs ${w.claims})`);
      return {
        ...w,
        arms: Object.assign({}, ...parts.map((p) => p.arms)),
        kinds: Object.assign({}, ...parts.map((p) => p.kinds)),
        cost: Object.assign({}, ...parts.map((p) => p.cost ?? {})),
        diagnostics: Object.assign({}, ...parts.map((p) => p.diagnostics ?? {})),
        peak_rss: parts.reduce<Record<string, number>>((acc, p) => {
          for (const [k, v] of Object.entries(p.peak_rss ?? {})) acc[k] = Math.max(acc[k] ?? 0, v);
          return acc;
        }, {}),
      };
    });
}

export interface ArmSummary {
  arm: string;
  stale_serve_rate: Interval;
  recall: Interval;
  served_false: number;
  served: number;
}

/** Pooled rates with bootstrap CIs over windows (the independent unit). */
export function summarise(windows: readonly WindowResult[]): ArmSummary[] {
  const names = [...new Set(windows.flatMap((w) => Object.keys(w.arms)))];
  return names.map((arm) => {
    const units = windows.map((w) => w.arms[arm]!).filter(Boolean);
    return {
      arm,
      stale_serve_rate: bootstrap(units, ratioOfSums<Tally>((t) => t.served_false, (t) => t.served_true + t.served_false)),
      recall: bootstrap(units, ratioOfSums<Tally>((t) => t.served_true, (t) => t.served_true + t.withheld_true)),
      served_false: units.reduce((n, t) => n + t.served_false, 0),
      served: units.reduce((n, t) => n + t.served_true + t.served_false, 0),
    };
  });
}

export const pct = (i: Interval): string =>
  Number.isNaN(i.estimate) ? "n/a" : `${(i.estimate * 100).toFixed(1)}% [${(i.lo * 100).toFixed(1)}, ${(i.hi * 100).toFixed(1)}]`;

export function renderFreshness(windows: readonly WindowResult[]): string {
  const repos = [...new Set(windows.map((w) => path.basename(w.repo)))];
  const lines = [
    "## 1a Freshness (H1)",
    "",
    `${windows.length} windows over ${repos.length} repositories (${repos.join(", ")}); ` +
      `${windows.reduce((n, w) => n + w.claims, 0)} claims; ${windows.reduce((n, w) => n + w.claims * w.steps, 0)} claim-checks.`,
    "Rates are pooled; brackets are 95% bootstrap CIs over windows.",
    "",
    "| arm | stale-serve rate | recall of true claims | false claims served |",
    "|---|---|---|---|",
  ];
  for (const s of summarise(windows)) {
    lines.push(`| ${s.arm} | ${pct(s.stale_serve_rate)} | ${pct(s.recall)} | ${s.served_false} of ${s.served} |`);
  }
  const armNames = summarise(windows).map((s) => s.arm).filter((a) => a !== "mortin-nofp");
  lines.push("", "By claim kind (pooled stale-serve rate / recall):", "", `| kind | ${armNames.join(" | ")} |`, `|---|${armNames.map(() => "---").join("|")}|`);
  for (const kind of ["sig", "const", "exists"]) {
    const sum = (key: string): Tally =>
      windows.reduce((acc, w) => {
        const t = w.kinds?.[key];
        if (t) for (const k of Object.keys(acc) as (keyof Tally)[]) acc[k] += t[k];
        return acc;
      }, emptyTally());
    const rate = (a: number, b: number): string => (b === 0 ? "n/a" : `${((a / b) * 100).toFixed(1)}%`);
    const cells = armNames.map((arm) => {
      const t = sum(`${arm}/${kind}`);
      return `${rate(t.served_false, t.served_false + t.served_true)} / ${rate(t.served_true, t.served_true + t.withheld_true)}`;
    });
    lines.push(`| ${kind} | ${cells.join(" | ")} |`);
  }
  lines.push("", renderCost(windows));
  const diag = new Map<string, number>();
  for (const w of windows) for (const [arm, d] of Object.entries(w.diagnostics ?? {})) for (const [k, v] of Object.entries(d)) diag.set(`${arm} ${k}`, (diag.get(`${arm} ${k}`) ?? 0) + v);
  if (diag.size > 0) lines.push("", ...[...diag].map(([k, v]) => `- ${k} (summed over windows, last step): ${v}`));
  return lines.join("\n");
}

const median = (xs: number[]): number => {
  const v = [...xs].sort((a, b) => a - b);
  return v.length === 0 ? NaN : v.length % 2 ? v[(v.length - 1) / 2]! : (v[v.length / 2 - 1]! + v[v.length / 2]!) / 2;
};
const mb = (b: number): string => (Number.isFinite(b) && b > 0 ? `${(b / 1024 ** 2).toFixed(b < 10 * 1024 ** 2 ? 2 : 0)} MB` : "n/a");
const secs = (ms: number): string => (Number.isFinite(ms) ? (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`) : "n/a");

/** Time, disk, RAM and context cost per arm. Medians over windows; RAM is the peak over all windows. */
export function renderCost(windows: readonly WindowResult[]): string {
  const arms = [...new Set(windows.flatMap((w) => Object.keys(w.cost ?? {})))];
  if (arms.length === 0) return "";
  const lines = [
    "### Cost per arm",
    "",
    "Store = writing one window's claims; serve = one step (update from the commit, where the tool does that, then recall).",
    "Peak RAM is sampled every 2 s over the arm's own processes (a lower bound); in-process arms share `bench-process`.",
    "",
    "| arm | store (median/window) | serve (median/step) | total time | disk (median/window) | peak RAM | context tokens (median/step) |",
    "|---|---|---|---|---|---|---|",
  ];
  const peak = (key: string): number => Math.max(0, ...windows.map((w) => w.peak_rss?.[key] ?? 0));
  for (const arm of arms) {
    const cs = windows.map((w) => w.cost?.[arm]).filter((c): c is ArmCost => c !== undefined);
    const tok = windows
      .map((w) => {
        const c = w.cost?.[arm];
        const t = w.diagnostics?.[arm]?.context_tokens ?? c?.served_tokens;
        return t !== undefined && c && c.serves > 0 ? t / c.serves : undefined;
      })
      .filter((x): x is number => x !== undefined);
    const total = cs.reduce((n, c) => n + c.store_ms + c.serve_ms, 0);
    lines.push(
      `| ${arm} | ${secs(median(cs.map((c) => c.store_ms)))} | ${secs(median(cs.map((c) => c.serve_ms / Math.max(1, c.serves))))} | ${secs(total)} | ` +
        `${mb(median(cs.map((c) => c.disk_bytes)))} | ${peak(arm) > 0 ? mb(peak(arm)) : "in bench-process"} | ${tok.length ? Math.round(median(tok)) : "n/a"} |`,
    );
  }
  const shared = [...new Set(windows.flatMap((w) => Object.keys(w.peak_rss ?? {})))].filter((k) => k === "bench-process" || k.startsWith("shared:"));
  if (shared.length) lines.push("", ...shared.map((k) => `- ${k.replace("shared:", "shared service ")}: peak ${mb(peak(k))}`));
  return lines.join("\n");
}

const AIDER_TIKTOKEN = path.resolve(import.meta.dirname, "..", "competitors", "py-aider", "tiktoken");
const SERENA_CACHE = path.resolve(import.meta.dirname, "..", "competitors", "py-serena", "cache");

/** Every arm the bench knows, built lazily; `available` says whether it can run here. */
const ARM_FACTORIES: { name: string; available: () => boolean; make: (scratch: string) => FreshnessArm }[] = [
  { name: "mortin-full", available: () => true, make: (s) => mortinArm(path.join(s, "vault.db")) },
  { name: "mortin-body-anchor", available: () => true, make: (s) => mortinArm(path.join(s, "vault-body.db"), "body") },
  { name: "mortin-nofp", available: () => true, make: () => notesArm("mortin-nofp") },
  { name: "notes", available: () => true, make: () => notesArm("notes") },
  { name: "memorix", available: memorixInstalled, make: (s) => memorixArm(s) },
  { name: "memorix-suspect-served", available: memorixInstalled, make: (s) => memorixArm(s, { serveSuspect: true }) },
  { name: "agentmemory", available: agentmemoryInstalled, make: agentmemoryArm },
  {
    name: "serena",
    available: () => pyInstalled("serena"),
    make: (s) =>
      pyArm("serena", "serena", s, {
        env: {
          UV_CACHE_DIR: path.join(SERENA_CACHE, "uv"),
          UV_TOOL_DIR: path.join(SERENA_CACHE, "uv-tools"),
          PYRIGHT_PYTHON_CACHE_DIR: path.join(SERENA_CACHE, "pyright"),
          XDG_CACHE_HOME: path.join(SERENA_CACHE, "xdg"),
        },
      }),
  },
  { name: "aider-repomap", available: () => pyInstalled("aider"), make: (s) => pyArm("aider-repomap", "aider", s, { env: { TIKTOKEN_CACHE_DIR: AIDER_TIKTOKEN } }) },
  {
    name: "aider-repomap-best",
    available: () => pyInstalled("aider"),
    make: (s) => pyArm("aider-repomap-best", "aider", s, { env: { TIKTOKEN_CACHE_DIR: AIDER_TIKTOKEN, MORTIN_BENCH_AIDER_BEST: "1" } }),
  },
  { name: "mem0", available: () => pyInstalled("mem0"), make: (s) => pyArm("mem0", "mem0", s) },
  { name: "graphiti", available: () => pyInstalled("graphiti"), make: (s) => pyArm("graphiti", "graphiti", s) },
  { name: "letta", available: () => pyInstalled("letta"), make: (s) => pyArm("letta", "letta", s) },
  { name: "cline-memory-bank", available: clineInstalled, make: clineArm },
];

export const ARM_NAMES = ARM_FACTORIES.map((a) => a.name);

/** Arms to run: `only` picks by name (all available arms when empty); competitors can be skipped by env for unit tests. */
export function selectArms(only: readonly string[] = []): (scratch: string) => FreshnessArm[] {
  const unknown = only.filter((n) => !ARM_NAMES.includes(n));
  if (unknown.length) throw new Error(`unknown arm(s): ${unknown.join(", ")}; known: ${ARM_NAMES.join(", ")}`);
  const skipCompetitors = process.env.MORTIN_BENCH_SKIP_COMPETITORS === "1";
  const chosen = ARM_FACTORIES.filter((a) =>
    only.length ? only.includes(a.name) : !skipCompetitors || ["mortin-full", "mortin-body-anchor", "mortin-nofp", "notes"].includes(a.name),
  ).filter((a) => {
    if (a.available()) return true;
    process.stderr.write(`arm ${a.name} not installed; skipped\n`);
    return false;
  });
  return (scratch) => chosen.map((a) => a.make(scratch));
}

export const defaultArms = (scratch: string): FreshnessArm[] => selectArms()(scratch);

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      repo: { type: "string", multiple: true },
      windows: { type: "string", default: "4" },
      steps: { type: "string", default: "8" },
      claims: { type: "string", default: "120" },
      out: { type: "string" },
      arms: { type: "string" },
    },
  });
  const makeArms = selectArms((values.arms ?? "").split(",").map((a) => a.trim()).filter(Boolean));
  const repos = values.repo ?? [];
  if (repos.length === 0) throw new Error("pass at least one --repo <path>");
  const nWindows = Number(values.windows);
  const nSteps = Number(values.steps);
  const results: WindowResult[] = [];
  for (const repo of repos) {
    const workdir = mkdtempSync(path.join(os.tmpdir(), "mortin-fresh-repo-"));
    try {
      // A local clone: the source repository is only read.
      try {
        git(os.tmpdir(), ["clone", "-q", "--no-checkout", path.resolve(repo), workdir]);
      } catch (err) {
        process.stderr.write(`skip ${repo}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}\n`);
        continue;
      }
      const commits = git(workdir, ["rev-list", "--first-parent", "--reverse", "HEAD"]).split("\n").filter(Boolean);
      if (commits.length < nSteps + 1) {
        process.stderr.write(`skip ${repo}: ${commits.length} commits\n`);
        continue;
      }
      const span = commits.length - nSteps - 1;
      const starts = [...new Set(Array.from({ length: nWindows }, (_, w) => Math.floor((w * span) / Math.max(1, nWindows - 1))))];
      for (const i of starts) {
        const window = await runWindow(workdir, repo, commits[i]!, commits.slice(i + 1, i + 1 + nSteps), Number(values.claims), makeArms);
        if (window) {
          results.push(window);
          process.stderr.write(`${path.basename(repo)} @${window.start.slice(0, 7)}: ${window.claims} claims\n`);
        }
      }
    } finally {
      removeTemp(workdir);
    }
  }
  const markdown = renderFreshness(results);
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ windows: results }, null, 2)}\n`);
  process.stdout.write(`${markdown}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
