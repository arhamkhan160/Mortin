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
