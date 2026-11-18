import { readdir, stat } from "node:fs/promises";
import type { Dirent } from "node:fs";
import { DEFINITION_RE } from "../core/anchor.ts";
import { fingerprintLines, splitLines } from "../core/fingerprint.ts";
import { git, isGitRepo } from "../core/git.ts";
import { PathOutsideRootError, resolveInside, toVaultPath } from "../core/paths.ts";
import { readFileLines, readTextFile } from "../core/verify.ts";
import { jsonBlock, type ToolDeps } from "../tools/context.ts";
import { recordAccess } from "./access.ts";
import { recordMetric } from "../meter/record.ts";
import { recordStructuralFacts } from "./facts.ts";
import { isIgnoredPath } from "./ignore.ts";

export const DEFAULT_READ_LIMIT = 400;
export const MAX_READ_LIMIT = 2000;
export const DEFAULT_SEARCH_RESULTS = 60;
export const MAX_SEARCH_RESULTS = 200;

export class ReadToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReadToolError";
  }
}

export interface ReadCodeInput {
  file: string;
  offset?: number;
  limit?: number;
}

export interface ReadCodeOutput {
  file: string;
  line_start: number;
  line_end: number;
  total_lines: number;
  truncated: boolean;
  text: string;
}

function positiveInt(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(Math.floor(value), max));
}

function firstDefinition(lines: readonly string[]): string | null {
  for (const line of lines) {
    const m = DEFINITION_RE.exec(line);
    if (m && m[1]) return m[1];
  }
  return null;
}

/**
 * The owned read tool (§12.7). Never caches contents: a second read reflects a
 * write that happened in between. One access row with the actual range returned.
 */
export async function readCode(deps: ToolDeps, input: ReadCodeInput): Promise<ReadCodeOutput> {
  if (typeof input.file !== "string" || input.file.trim().length === 0) {
    throw new ReadToolError("file is required");
  }
  let resolved: { vaultPath: string; absolute: string };
  try {
    resolved = resolveInside(deps.root, input.file);
  } catch (err) {
    if (err instanceof PathOutsideRootError) throw new ReadToolError(err.message);
    throw err;
  }
  const offset = positiveInt(input.offset, 1, Number.MAX_SAFE_INTEGER);
  const limit = positiveInt(input.limit, DEFAULT_READ_LIMIT, MAX_READ_LIMIT);

  let all: string[];
  try {
    all = await readFileLines(resolved.absolute);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new ReadToolError(`cannot read ${resolved.vaultPath}: ${reason}`);
  }

  if (all.length === 0) {
    recordAccess(deps.db, {
      task_id: deps.task_id ?? null,
      session_id: deps.session_id ?? null,
      path: resolved.vaultPath,
      symbol: null,
      line_start: null,
      line_end: null,
      fingerprint: null,
      action: "read",
    });
    return {
      file: resolved.vaultPath,
      line_start: 0,
      line_end: 0,
      total_lines: 0,
      truncated: false,
      text: "(file is empty)",
    };
  }
  if (offset > all.length) {
    throw new ReadToolError(
      `offset ${offset} is beyond the end of ${resolved.vaultPath} (${all.length} lines)`,
    );
  }

  const end = Math.min(offset + limit - 1, all.length);
  const selected = all.slice(offset - 1, end);
  const text = selected.map((line, i) => `${offset + i}: ${line}`).join("\n");
  const fingerprint = fingerprintLines(selected);

  // A4: same task, same range, unchanged bytes = a read the chest could have saved.
  const seen = deps.db.all<{ n: number }>(
    `SELECT COUNT(*) AS n FROM access
      WHERE task_id IS ? AND path = ? AND action = 'read' AND fingerprint = ?
        AND line_start = ? AND line_end = ?`,
    deps.task_id ?? null,
    resolved.vaultPath,
    fingerprint,
    offset,
    end,
  );
  if (Number(seen[0]?.n ?? 0) > 0) {
    recordMetric(deps.db, {
      name: "redundant_read",
      meta: { path: resolved.vaultPath, line_start: offset, line_end: end },
      task_id: deps.task_id ?? null,
      session_id: deps.session_id ?? null,
    });
  }

  const symbol = firstDefinition(selected);
  recordAccess(deps.db, {
    task_id: deps.task_id ?? null,
    session_id: deps.session_id ?? null,
    path: resolved.vaultPath,
    symbol,
    line_start: offset,
    line_end: end,
    fingerprint,
    action: "read",
  });

  if (deps.config.capture.structuralFacts) {
    recordStructuralFacts(
      {
        db: deps.db,
        root: deps.root,
        maxFactsPerFile: deps.config.maxFactsPerFile,
        task_id: deps.task_id ?? null,
        session_id: deps.session_id ?? null,
      },
      resolved.vaultPath,
      selected,
      offset,
    );
  }

  return {
    file: resolved.vaultPath,
    line_start: offset,
    line_end: end,
    total_lines: all.length,
    truncated: end < all.length,
    text,
  };
}

export function renderReadCode(output: ReadCodeOutput): string {
  const json = jsonBlock({
    file: output.file,
    line_start: output.line_start,
    line_end: output.line_end,
    total_lines: output.total_lines,
    truncated: output.truncated,
  });
  return `${output.text}\n${json}`;
}

export interface SearchCodeInput {
  pattern: string;
  path?: string;
  max_results?: number;
}

export interface SearchMatch {
  file: string;
  line: number;
  text: string;
}

export interface SearchCodeOutput {
  pattern: string;
  matches: SearchMatch[];
  files: string[];
  truncated: boolean;
  text: string;
}

function parseGitGrep(stdout: string): SearchMatch[] {
  const matches: SearchMatch[] = [];
  for (const line of splitLines(stdout)) {
    const m = /^(.+?):(\d+):(.*)$/.exec(line);
    if (!m) continue;
    const file = toVaultPath(m[1]!);
    const n = Number(m[2]);
    if (!Number.isInteger(n) || n < 1) continue;
    matches.push({ file, line: n, text: m[3]!.replace(/\r$/, "") });
  }
  return matches;
}

async function walkFiles(
  root: string,
  rel: string,
  deps: ToolDeps,
  out: string[],
  budget: { left: number },
): Promise<void> {
  if (budget.left <= 0) return;
  const { absolute } = resolveInside(root, rel);
  let entries: Dirent[];
  try {
    entries = await readdir(absolute, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (budget.left <= 0) return;
    if (entry.isSymbolicLink()) continue;
    const child = rel === "." || rel === "" ? entry.name : `${rel}/${entry.name}`;
    if (entry.isDirectory()) {
      if (isIgnoredPath(`${child}/x`, root, deps.config)) continue;
      await walkFiles(root, child, deps, out, budget);
      continue;
    }
    if (!entry.isFile()) continue;
    if (isIgnoredPath(child, root, deps.config)) continue;
    out.push(child);
    budget.left--;
  }
}

async function searchJs(deps: ToolDeps, relPath: string, regex: RegExp, max: number): Promise<SearchMatch[]> {
  let targets: string[];
  const resolved = resolveInside(deps.root, relPath);
  let isFile = false;
  try {
    isFile = (await stat(resolved.absolute)).isFile();
  } catch {
    isFile = false;
  }
  if (isFile) {
    targets = [toVaultPath(relPath)];
  } else {
    const found: string[] = [];
    await walkFiles(deps.root, relPath, deps, found, { left: 5000 });
    targets = found.sort();
  }

  const matches: SearchMatch[] = [];
  for (const file of targets) {
    if (matches.length >= max) break;
    let lines: string[];
    try {
      lines = splitLines(await readTextFile(resolveInside(deps.root, file).absolute));
    } catch {
      continue;
    }
    for (let i = 0; i < lines.length && matches.length < max; i++) {
      const line = lines[i]!;
      if (regex.test(line)) matches.push({ file, line: i + 1, text: line.replace(/\r$/, "") });
    }
  }
  return matches;
}

function groupByFile(matches: readonly SearchMatch[]): Map<string, { start: number; end: number }> {
  const grouped = new Map<string, { start: number; end: number }>();
  for (const m of matches) {
    const current = grouped.get(m.file);
    if (current) {
      current.start = Math.min(current.start, m.line);
      current.end = Math.max(current.end, m.line);
    } else {
      grouped.set(m.file, { start: m.line, end: m.line });
    }
  }
  return grouped;
}

/**
 * The owned search tool (§12.8). `git grep` when git is present, otherwise a
 * bounded JS walk with the same interface and the same access recording.
 */
export async function searchCode(deps: ToolDeps, input: SearchCodeInput): Promise<SearchCodeOutput> {
  if (typeof input.pattern !== "string" || input.pattern.length === 0) {
    throw new ReadToolError("pattern is required");
  }
  const max = positiveInt(input.max_results, DEFAULT_SEARCH_RESULTS, MAX_SEARCH_RESULTS);
  const relPath = input.path === undefined || input.path === "" ? "." : toVaultPath(input.path);
  try {
    resolveInside(deps.root, relPath);
  } catch (err) {
    if (err instanceof PathOutsideRootError) throw new ReadToolError(err.message);
    throw err;
  }

  let all: SearchMatch[] = [];
  if (isGitRepo(deps.root)) {
    const result = git(deps.root, [
      "grep",
      "-n",
      "-E",
      "-I",
      "--untracked",
      "-e",
      input.pattern,
      "--",
      relPath,
    ]);
    // 1 means "no matches", which is a successful search.
    if (!result.ok && result.status !== 1) {
      throw new ReadToolError(`git grep failed: ${result.stderr.trim() || "unknown error"}`);
    }
    all = parseGitGrep(result.stdout);
  } else {
    let regex: RegExp;
    try {
      regex = new RegExp(input.pattern);
    } catch (err) {
      throw new ReadToolError(`invalid pattern: ${err instanceof Error ? err.message : String(err)}`);
    }
    all = await searchJs(deps, relPath, regex, max + 1);
  }

  const truncated = all.length > max;
  const matches = all.slice(0, max);

  for (const [file, range] of groupByFile(matches)) {
    recordAccess(deps.db, {
      task_id: deps.task_id ?? null,
      session_id: deps.session_id ?? null,
      path: file,
      symbol: null,
      line_start: range.start,
      line_end: range.end,
      fingerprint: null,
      action: "search",
    });
  }

  const files = [...new Set(matches.map((m) => m.file))];
  const text = matches.map((m) => `${m.file}:${m.line}: ${m.text}`).join("\n");
  return { pattern: input.pattern, matches, files, truncated, text };
}

export function renderSearchCode(output: SearchCodeOutput): string {
  const json = jsonBlock({
    matches: output.matches.length,
    files: output.files,
    truncated: output.truncated,
  });
  const body =
    output.matches.length === 0
      ? `search_code: no matches for ${JSON.stringify(output.pattern)}`
      : output.text;
  return `${body}\n${json}`;
}
