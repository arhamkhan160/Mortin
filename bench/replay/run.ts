/**
 * Evaluation 1b (docs/eval-plan.md, H2): replay real Claude Code transcripts.
 *
 * Measures how much tool output is re-reading of code already read, split by
 * whether the earlier read was still in the context window or was lost to a
 * compaction. Then asks what Mortin could at most have saved: re-reads after
 * a compaction of files its post-compaction chest would list, minus the chest
 * tokens it injects. Measured from the transcript alone, the same way for any
 * memory system. Output is aggregate only: no paths, no content.
 *
 * Usage: node bench/replay/run.ts [--dir ~/.claude/projects] [--out results.json]
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { openVault } from "../../src/core/db.ts";
import { ensureTask } from "../../src/core/tasks.ts";
import { alreadyReadFiles, recordAccess, unsweptCounts } from "../../src/capture/access.ts";
import { renderSummary } from "../../src/compaction/summary.ts";
import { buildInjection } from "../../src/inject/build.ts";
import { readBlockLines } from "../../src/inject/render.ts";
import { DEFAULT_CONFIG } from "../../src/plugin/config.ts";
import { normalizeTool } from "../../src/hosts/events.ts";
import { classifyShell } from "../../src/hosts/shell.ts";
import { bootstrap, ratioOfSums, type Interval } from "../stats.ts";

const WHOLE = Number.POSITIVE_INFINITY;

export type ReplayEvent =
  | { kind: "read"; path: string; start: number; end: number; tokens: number }
  | { kind: "edit"; path: string }
  | { kind: "invalidate" }
  | { kind: "compact"; summary: string };

// Shell commands that may change files we cannot name: forget every read.
// Biased against Mortin on purpose: a re-read after one of these never counts as redundant.
const WRITE_RE =
  /sed\s+-i|(^|[^0-9&<>|])>{1,2}\s*[^&\s]|\btee\b|\b(mv|cp|rm|del|move|copy)\b|\bgit\s+(checkout|apply|stash|reset|pull|merge|rebase|restore|switch|am|cherry-pick)\b|\b(npm|pnpm|yarn)\s+(install|i|add|run)\b|Set-Content|Out-File|Add-Content|Remove-Item|Move-Item|Copy-Item|\b(py|python3?|node|bun|deno)\s+\S+\.(py|js|ts|mjs)\b/i;

export const tokensOf = (chars: number): number => Math.ceil(chars / 4);

function resultChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) {
    return content.reduce((n: number, b: unknown) => n + (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text.length : 0), 0);
  }
  return 0;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (b && typeof b === "object" ? String((b as { text?: unknown }).text ?? "") : "")).join("\n");
  return "";
}

/** Repo-relative when inside cwd; case-folded on Windows so keys match. */
function keyPath(cwd: string, p: string): string {
  const abs = path.isAbsolute(p) ? p : path.resolve(cwd, p);
  const rel = path.relative(cwd, abs);
  const out = (rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel).replace(/\\/g, "/");
  return process.platform === "win32" ? out.toLowerCase() : out;
}

export interface ParsedSession {
  events: ReplayEvent[];
  toolTokens: number;
}

/** Main-thread tool calls in order. Subagent (sidechain) turns are a separate context. */
export function parseTranscript(text: string): ParsedSession {
  const uses = new Map<string, { name: string; input: Record<string, unknown>; cwd: string }>();
  const events: ReplayEvent[] = [];
  let toolTokens = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    let e: any;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (e.isSidechain) continue;
    const content = e.message?.content;
    if (e.type === "user" && e.isCompactSummary) {
      events.push({ kind: "compact", summary: textOf(content) });
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (e.type === "assistant" && block?.type === "tool_use") {
        uses.set(block.id, { name: block.name, input: block.input ?? {}, cwd: e.cwd ?? process.cwd() });
      } else if (e.type === "user" && block?.type === "tool_result") {
        const use = uses.get(block.tool_use_id);
        if (!use) continue;
        const tokens = tokensOf(resultChars(block.content));
        toolTokens += tokens;
        if (block.is_error) continue;
        const tool = normalizeTool("claude", use.name, use.input, block.content, {});
        if (!tool) continue;
        if (tool.kind === "read") {
          events.push({ kind: "read", path: keyPath(use.cwd, tool.path), start: tool.start ?? 1, end: tool.end ?? WHOLE, tokens });
        } else if (tool.kind === "edit") {
          if (tool.path) events.push({ kind: "edit", path: keyPath(use.cwd, tool.path) });
          else events.push({ kind: "invalidate" });
        } else if (tool.kind === "exec") {
          const actions = classifyShell(tool.cmd);
          const reads = actions.filter((a) => a.kind === "read");
          if (WRITE_RE.test(tool.cmd)) events.push({ kind: "invalidate" });
          for (const r of reads) {
            if (r.kind !== "read") continue;
            const start = r.tail !== undefined ? Number.MAX_SAFE_INTEGER - r.tail : (r.start ?? 1);
            events.push({ kind: "read", path: keyPath(use.cwd, r.path), start, end: r.end ?? WHOLE, tokens: Math.ceil(tokens / reads.length) });
          }
        }
      }
    }
  }
  return { events, toolTokens };
}

export interface SessionStats {
  toolTokens: number;
  reads: number;
  readTokens: number;
  redundantInWindow: number;
  redundantAcrossCompact: number;
  /** Across-compaction re-reads of files the post-compaction chest lists. */
  chestCovered: number;
  /** Tokens of the full chest Mortin injects after each compaction. */
  chestTokens: number;
  compactions: number;
  filesBeforeCompact: number;
  hostSummaryMentions: number;
  mortinSummaryMentions: number;
}

const mentions = (summary: string, files: Iterable<string>): number => {
  const lower = summary.toLowerCase();
  let n = 0;
  for (const f of files) if (lower.includes(path.posix.basename(f))) n++;
  return n;
};

/**
 * Walk the events once. A read is redundant when an earlier read of the same
 * file covers its range with no edit in between. Mortin's state is rebuilt
 * with the real access and summary code on a scratch vault.
 */
export async function analyse(
  events: readonly ReplayEvent[],
  toolTokens: number,
  scratch: string,
  options: { shellWritesInvalidate?: boolean } = {},
): Promise<SessionStats> {
  const invalidates = options.shellWritesInvalidate ?? true;
  const s: SessionStats = {
    toolTokens,
    reads: 0,
    readTokens: 0,
    redundantInWindow: 0,
    redundantAcrossCompact: 0,
    chestCovered: 0,
    chestTokens: 0,
    compactions: 0,
    filesBeforeCompact: 0,
    hostSummaryMentions: 0,
    mortinSummaryMentions: 0,
  };
  const vault = await openVault(path.join(scratch, `v${Math.random().toString(36).slice(2)}.db`));
  const db = vault.db;
  const task = "replay";
  ensureTask(db, task, "replay");
  const config = { ...DEFAULT_CONFIG };
  try {
    let epoch = 0;
    let chestFiles = new Set<string>();
    const prior = new Map<string, { start: number; end: number; epoch: number }[]>();
    for (const ev of events) {
      if (ev.kind === "invalidate") {
        if (invalidates) prior.clear();
      } else if (ev.kind === "edit") {
        prior.delete(ev.path);
        recordAccess(db, { task_id: task, session_id: task, path: ev.path, action: "edit" });
      } else if (ev.kind === "compact") {
        s.compactions++;
        const filesRead = alreadyReadFiles(db, task);
        chestFiles = new Set(readBlockLines(filesRead, unsweptCounts(db, task)).files.map((f) => f.path));
        const chest = await buildInjection({ db, config, taskId: task, sessionId: task, turnAccesses: [] });
        s.chestTokens += chest.tokens;
        const paths = filesRead.map((f) => f.path);
        s.filesBeforeCompact += paths.length;
        s.hostSummaryMentions += mentions(ev.summary, paths);
        s.mortinSummaryMentions += mentions(renderSummary(db, task, config), paths);
        epoch++;
      } else {
        s.reads++;
        s.readTokens += ev.tokens;
        const covers = (prior.get(ev.path) ?? []).filter((p) => p.start <= ev.start && p.end >= ev.end);
        if (covers.some((p) => p.epoch === epoch)) s.redundantInWindow += ev.tokens;
        else if (covers.length > 0) {
          s.redundantAcrossCompact += ev.tokens;
          if (chestFiles.has(ev.path)) s.chestCovered += ev.tokens;
        }
        const list = prior.get(ev.path) ?? [];
        list.push({ start: ev.start, end: ev.end, epoch });
        prior.set(ev.path, list);
        recordAccess(db, {
          task_id: task,
          session_id: task,
          path: ev.path,
          line_start: ev.start === 1 && ev.end === WHOLE ? null : Math.min(ev.start, 1_000_000),
          line_end: ev.end === WHOLE ? null : ev.end,
          action: "read",
        });
      }
    }
  } finally {
    db.close();
  }
  return s;
}

const pct = (i: Interval): string =>
  Number.isNaN(i.estimate) ? "n/a" : `${(i.estimate * 100).toFixed(1)}% [${(i.lo * 100).toFixed(1)}, ${(i.hi * 100).toFixed(1)}]`;

export function renderReplay(sessions: readonly SessionStats[], liberal: readonly SessionStats[] = []): string {
  const sum = (k: keyof SessionStats): number => sessions.reduce((n, s) => n + s[k], 0);
  const redundant = (s: SessionStats): number => s.redundantInWindow + s.redundantAcrossCompact;
  const net = (s: SessionStats): number => s.chestCovered - s.chestTokens;
  const h2 = bootstrap(sessions, ratioOfSums<SessionStats>(net, redundant));
  const share = bootstrap(sessions, ratioOfSums<SessionStats>(redundant, (s) => s.toolTokens));
  const withCompact = sessions.filter((s) => s.compactions > 0);
  return [
    "## 1b Transcript replay (H2)",
    "",
    `${sessions.length} sessions with at least one file read; ${withCompact.length} of them compacted (${sum("compactions")} compactions).`,
    "Tokens are estimated as characters / 4 of tool results. Brackets are 95% bootstrap CIs over sessions.",
    "",
    "| quantity | tokens |",
    "|---|---|",
    `| all tool output | ${sum("toolTokens")} |`,
    `| file reads | ${sum("readTokens")} (${sum("reads")} reads) |`,
    `| redundant re-reads, earlier read still in context | ${sum("redundantInWindow")} |`,
    `| redundant re-reads, earlier read lost to compaction | ${sum("redundantAcrossCompact")} |`,
    `| ... of files Mortin's post-compaction chest lists | ${sum("chestCovered")} |`,
    `| Mortin full chests injected after compaction | ${sum("chestTokens")} |`,
    "",
    `- Redundant re-reads as a share of all tool output: ${pct(share)}`,
    `- H2 lower bound (unknown shell writes forget every read): ${pct(h2)}`,
    ...(liberal.length > 0
      ? [
          `- **H2 upper bound** (only Edit/Write forget a read; pre-registered metric): ${pct(
            bootstrap(liberal, ratioOfSums<SessionStats>(net, redundant)),
          )}; re-reads lost to compaction ${liberal.reduce((n, s) => n + s.redundantAcrossCompact, 0)} tokens, ` +
            `chest-covered ${liberal.reduce((n, s) => n + s.chestCovered, 0)}, all redundant ${liberal.reduce((n, s) => n + redundant(s), 0)}`,
        ]
      : []),
    `- Files read before a compaction that the summary names: host ${sum("hostSummaryMentions")} of ${sum("filesBeforeCompact")}, ` +
      `Mortin ${sum("mortinSummaryMentions")} of ${sum("filesBeforeCompact")}`,
    "",
    "Mortin cannot remove re-reads whose earlier read is still in context: it adds no content there.",
    "The upper bound assumes every listed re-read is skipped, which a model will not always do.",
  ].join("\n");
}

function transcripts(dir: string): string[] {
  const out: string[] = [];
  for (const sub of readdirSync(dir)) {
    const full = path.join(dir, sub);
    if (!statSync(full).isDirectory()) continue;
    for (const f of readdirSync(full)) if (f.endsWith(".jsonl")) out.push(path.join(full, f));
  }
  return out.sort();
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { dir: { type: "string", default: path.join(os.homedir(), ".claude", "projects") }, out: { type: "string" } },
  });
  const scratch = mkdtempSync(path.join(os.tmpdir(), "mortin-replay-"));
  const sessions: SessionStats[] = [];
  const liberal: SessionStats[] = [];
  try {
    for (const file of transcripts(values.dir!)) {
      const parsed = parseTranscript(readFileSync(file, "utf8"));
      const stats = await analyse(parsed.events, parsed.toolTokens, scratch);
      if (stats.reads === 0) continue;
      sessions.push(stats);
      liberal.push(await analyse(parsed.events, parsed.toolTokens, scratch, { shellWritesInvalidate: false }));
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
  if (values.out) writeFileSync(values.out, `${JSON.stringify({ sessions, liberal }, null, 2)}\n`);
  process.stdout.write(`${renderReplay(sessions, liberal)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err: unknown) => {
    process.stderr.write(`error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}
