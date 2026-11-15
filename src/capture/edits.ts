import { git, headCommit } from "../core/git.ts";
import { fingerprintRange, splitLines } from "../core/fingerprint.ts";
import { insertDrawer, updateMechanical, type Drawer } from "../core/drawers.ts";
import { resolveInside, toVaultPath } from "../core/paths.ts";
import { readFileLines } from "../core/verify.ts";
import type { Db } from "../core/db.ts";
import type { MortinConfig } from "../plugin/config.ts";
import { countAutoDrawers, recordAccess } from "./access.ts";
import { isIgnoredPath } from "./ignore.ts";

export const AUTO_DRAWER_LIMIT = 200;

export interface WorkingFile {
  file: string;
  patch: string;
  status: "added" | "deleted" | "modified";
  additions?: number;
  deletions?: number;
}

export interface HunkRange {
  start: number;
  end: number;
}

const HUNK_RE = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * New-file side line ranges from a unified diff. `-U0` is used everywhere, so
 * these are the only lines that changed; the edit anchor is their union.
 */
export function parseHunkRanges(patch: string): HunkRange[] {
  const ranges: HunkRange[] = [];
  for (const line of splitLines(patch)) {
    const m = HUNK_RE.exec(line);
    if (!m) continue;
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (!Number.isInteger(start)) continue;
    if (count <= 0) {
      // A pure deletion has no new lines; anchor the surrounding line.
      const at = Math.max(1, start);
      ranges.push({ start: at, end: at });
    } else if (start >= 1) {
      ranges.push({ start, end: start + count - 1 });
    }
  }
  return ranges;
}

function unionRange(ranges: readonly HunkRange[], lineCount: number): HunkRange | null {
  if (ranges.length === 0) return null;
  let start = Number.POSITIVE_INFINITY;
  let end = 0;
  for (const r of ranges) {
    start = Math.min(start, Math.max(1, r.start));
    end = Math.max(end, r.end);
  }
  end = Math.min(end, lineCount);
  start = Math.min(start, end);
  if (start < 1 || end < 1) return null;
  return { start, end };
}

function plusPath(line: string): string | null {
  const m = /^\+\+\+ (?:b\/)?(.+)$/.exec(line);
  if (!m) return null;
  const p = m[1]!.trim();
  if (p === "/dev/null") return null;
  return toVaultPath(p);
}

/** Parse `git diff` output into one record per file. */
export function parseUnifiedDiff(text: string): WorkingFile[] {
  const lines = splitLines(text);
  const files: WorkingFile[] = [];
  let current: WorkingFile | null = null;
  let patch: string[] = [];
  let added = 0;
  let deleted = 0;
  const flush = () => {
    if (!current) return;
    files.push({ ...current, patch: patch.join("\n"), additions: added, deletions: deleted });
    current = null;
    patch = [];
    added = 0;
    deleted = 0;
  };
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      current = { file: "", patch: "", status: "modified" };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+++ ")) {
      const p = plusPath(line);
      if (p === null) {
        current.status = "deleted";
      } else {
        current.file = p;
      }
      continue;
    }
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) deleted++;
    patch.push(line);
  }
  flush();
  return files.filter((f) => f.file.length > 0);
}

/**
 * Fallback when the host does not expose `ctx.vcs.diff`. Sync and bounded: it
 * is the same git invocation the host makes, not a second implementation of git.
 */
export function readWorkingTreeDiff(root: string): WorkingFile[] {
  const tracked = git(root, ["diff", "--unified=0", "--no-color", "--diff-filter=ACMR", "--"]);
  const files = tracked.ok ? parseUnifiedDiff(tracked.stdout) : [];
  const untracked = git(root, ["ls-files", "--others", "--exclude-standard", "-z"]);
  if (!untracked.ok) return files;
  for (const raw of untracked.stdout.split("\u0000")) {
    if (raw.trim().length === 0) continue;
    files.push({ file: toVaultPath(raw), patch: "", status: "added", additions: 0, deletions: 0 });
  }
  return files;
}

function isIgnored(rel: string, root: string, config: MortinConfig): boolean {
  return isIgnoredPath(rel, root, config);
}

function editSignature(file: WorkingFile): string {
  return `${file.status}:${file.additions ?? 0}:${file.deletions ?? 0}:${file.patch}`;
}

export interface EditSyncState {
  /** The first working-tree diff is the task's starting point, not an edit. */
  initialized: boolean;
  signatures: Map<string, string>;
}

export function newEditSyncState(): EditSyncState {
  return { initialized: false, signatures: new Map() };
}

export interface EditCaptureDeps {
  db: Db;
  root: string;
  config: MortinConfig;
  task_id: string | null;
  session_id: string | null;
}

export interface EditCaptureResult {
  changed: Drawer[];
  seen: number;
}

/**
 * Edit anchors (§12.0 capture point 3). One auto drawer per file per task;
 * later edits update its range and fingerprint in place. No diff is stored.
 */
export async function syncEditAnchors(
  deps: EditCaptureDeps,
  state: EditSyncState,
  files: readonly WorkingFile[],
): Promise<EditCaptureResult> {
  const changedFiles = files.filter(
    (f) => f.status !== "deleted" && f.file.length > 0 && !isIgnored(f.file, deps.root, deps.config),
  );

  if (!state.initialized) {
    for (const f of changedFiles) state.signatures.set(toVaultPath(f.file), editSignature(f));
    state.initialized = true;
    return { changed: [], seen: changedFiles.length };
  }

  const changed: Drawer[] = [];
  let autoCount = countAutoDrawers(deps.db, deps.task_id);
  for (const file of changedFiles) {
    const rel = toVaultPath(file.file);
    const sig = editSignature(file);
    if (state.signatures.get(rel) === sig) continue;
    state.signatures.set(rel, sig);

    let lines: string[];
    try {
      const { absolute } = resolveInside(deps.root, rel);
      lines = await readFileLines(absolute);
    } catch {
      // A file we cannot read cannot be anchored; the access trace is unchanged.
      continue;
    }
    if (lines.length === 0) continue;

    const hunks = parseHunkRanges(file.patch);
    const range =
      file.status === "added" ? { start: 1, end: lines.length } : unionRange(hunks, lines.length);
    if (!range) continue;

    const claim = `${rel}:${range.start}-${range.end} was modified during this task`;
    const fingerprint = fingerprintRange(lines, range.start, range.end);

    const existing = deps.db.all<Drawer>(
      "SELECT * FROM drawer WHERE task_id IS ? AND source = 'auto' AND kind = 'fact' AND file = ? AND symbol IS NULL ORDER BY id ASC LIMIT 1",
      deps.task_id,
      rel,
    )[0];

    if (existing) {
      updateMechanical(deps.db, existing.id, {
        claim,
        line_start: range.start,
        line_end: range.end,
        fingerprint,
      });
      changed.push({ ...existing, claim, line_start: range.start, line_end: range.end, fingerprint });
    } else if (autoCount < AUTO_DRAWER_LIMIT) {
      const drawer = insertDrawer(deps.db, {
        task_id: deps.task_id,
        kind: "fact",
        claim,
        file: rel,
        symbol: null,
        line_start: range.start,
        line_end: range.end,
        fingerprint,
        commit_hash: headCommit(deps.root),
        status: "verified",
        source: "auto",
      });
      changed.push(drawer);
      autoCount++;
    }

    recordAccess(deps.db, {
      task_id: deps.task_id,
      session_id: deps.session_id,
      path: rel,
      symbol: null,
      line_start: range.start,
      line_end: range.end,
      fingerprint,
      action: "edit",
    });
  }
  return { changed, seen: changedFiles.length };
}
