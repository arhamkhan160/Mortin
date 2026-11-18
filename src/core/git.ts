import { spawnSync } from "node:child_process";

export interface GitResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  status: number | null;
}

let gitMissing = false;

export function gitAvailable(): boolean {
  return !gitMissing;
}

/**
 * The only child process v1 spawns is git (§28.3): synchronous, bounded.
 * A missing git binary is not an error; callers degrade to hash-only.
 */
export function git(root: string, args: readonly string[]): GitResult {
  if (gitMissing) return { ok: false, stdout: "", stderr: "git missing", status: null };
  try {
    const r = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      windowsHide: true,
      timeout: 15_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (r.error) {
      const code = (r.error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") gitMissing = true;
      return { ok: false, stdout: r.stdout ?? "", stderr: r.error.message, status: r.status ?? null };
    }
    return { ok: r.status === 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "", status: r.status };
  } catch (err) {
    return {
      ok: false,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      status: null,
    };
  }
}

export function isGitRepo(root: string): boolean {
  return git(root, ["rev-parse", "--is-inside-work-tree"]).stdout.trim() === "true";
}

/** HEAD commit when the drawer was written; null outside git. */
export function headCommit(root: string): string | null {
  const r = git(root, ["rev-parse", "HEAD"]);
  if (!r.ok) return null;
  const sha = r.stdout.trim();
  return /^[0-9a-f]{7,64}$/i.test(sha) ? sha : null;
}

export function repoRoot(cwd: string): string {
  const r = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (r.ok && r.stdout.trim().length > 0) return r.stdout.trim();
  return cwd;
}

export interface DiffHunk {
  old_start: number;
  old_count: number;
  new_start: number;
  new_count: number;
  added: string[];
  removed: string[];
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Parse `git diff -U0` hunk headers and their +/- lines. */
export function parseDiffHunks(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  for (const line of splitDiffLines(patch)) {
    const m = HUNK_HEADER_RE.exec(line);
    if (m) {
      current = {
        old_start: Number(m[1]),
        old_count: m[2] === undefined ? 1 : Number(m[2]),
        new_start: Number(m[3]),
        new_count: m[4] === undefined ? 1 : Number(m[4]),
        added: [],
        removed: [],
      };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) current.added.push(line.slice(1));
    else if (line.startsWith("-") && !line.startsWith("---")) current.removed.push(line.slice(1));
  }
  return hunks;
}

function splitDiffLines(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** True when `file` in the working tree is byte-for-byte HEAD's version. */
export function matchesHead(root: string, file: string): boolean {
  return gitAvailable() && git(root, ["diff", "--quiet", "--no-ext-diff", "HEAD", "--", file]).ok;
}

/**
 * §9.5: one git invocation per distinct file per model call is the caller's
 * job. `null` means git could not answer (missing repo, missing commit, or a
 * diff failure); the caller must resolve that to `stale`.
 *
 * The diff is exact (only CR at end of line is ignored), so hunks map line
 * numbers correctly even when blank lines move; whether a change is cosmetic
 * is the caller's call, made on the hunk text.
 */
export function diffSinceCommit(root: string, commit: string, file: string): DiffHunk[] | null {
  if (!gitAvailable()) return null;
  const r = git(root, [
    "diff",
    "--ignore-cr-at-eol",
    "-U0",
    "--no-color",
    "--no-ext-diff",
    commit,
    "--",
    file,
  ]);
  if (!r.ok) return null;
  return parseDiffHunks(r.stdout);
}

/** A changed line is cosmetic only when it is entirely a comment (§9.5). */
export function isCommentLine(line: string): boolean {
  return /^\s*(?:\/\/|#|--|\/\*|\*|<!--)/.test(line);
}

/** Old-side overlap between a hunk and an anchor range. */
export function hunkIntersects(hunk: DiffHunk, start: number, end: number): boolean {
  if (hunk.old_count <= 0) {
    return hunk.old_start >= start && hunk.old_start < end;
  }
  const hunkEnd = hunk.old_start + hunk.old_count - 1;
  return hunk.old_start <= end && hunkEnd >= start;
}

/**
 * Map a 1-based old-file line to the current file through the hunks. Only
 * meaningful for lines outside every intersecting hunk; those are classified
 * before this is used.
 */
export function mapOldLine(hunks: readonly DiffHunk[], line: number): number {
  let mapped = line;
  for (const h of hunks) {
    if (h.old_count > 0) {
      const hunkEnd = h.old_start + h.old_count - 1;
      if (line > hunkEnd) mapped += h.new_count - h.old_count;
    } else if (line > h.old_start) {
      mapped += h.new_count;
    }
  }
  return mapped;
}
