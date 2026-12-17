import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

export interface TempDir {
  readonly dir: string;
  path: (...parts: string[]) => string;
  write: (rel: string, content: string) => Promise<void>;
  read: (rel: string) => Promise<string>;
  remove: (rel: string) => Promise<void>;
  cleanup: () => Promise<void>;
}

export async function provideTempDir(t: TestContext): Promise<TempDir> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mortin-test-"));
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  };
  t.after(cleanup);
  return {
    dir,
    path: (...parts: string[]) => path.join(dir, ...parts),
    write: async (rel, content) => {
      const target = path.join(dir, rel);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    },
    read: (rel) => readFile(path.join(dir, rel), "utf8"),
    remove: (rel) => rm(path.join(dir, rel), { force: true }),
    cleanup,
  };
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function git(dir: string, args: string[]): RunResult {
  const r = spawnSync("git", args, {
    cwd: dir,
    encoding: "utf8",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Mortin Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Mortin Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function initGitRepo(dir: string): void {
  const init = git(dir, ["init", "-q"]);
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  git(dir, ["checkout", "-q", "-b", "main"]);
  commitAll(dir, "initial");
}

export function commitAll(dir: string, message: string): string {
  const add = git(dir, ["add", "-A"]);
  if (add.status !== 0) throw new Error(`git add failed: ${add.stderr}`);
  const commit = git(dir, ["commit", "-q", "--allow-empty", "-m", message]);
  if (commit.status !== 0) throw new Error(`git commit failed: ${commit.stderr}`);
  return git(dir, ["rev-parse", "HEAD"]).stdout.trim();
}

/** Run the real CLI in a *new* process; M0 requires cross-process persistence. */
export function runCli(args: string[], cwd?: string): RunResult & { json: any } {
  const cli = path.resolve(import.meta.dirname, "..", "src", "cli", "index.ts");
  const r = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: 90_000,
    env: { ...process.env, MORTIN_DEBUG: "" },
  });
  const stdout = r.stdout ?? "";
  let json: any = undefined;
  if (r.status === 0) {
    try {
      json = JSON.parse(stdout);
    } catch {
      json = undefined;
    }
  }
  return { status: r.status, stdout, stderr: r.stderr ?? "", json };
}

export const ORDERS_TS = [
  "export function listOrders(orders) {",
  '  return orders.filter((o) => o.status === "PAID");',
  "}",
  "export const REFUND_WINDOW_DAYS = 30;",
  "",
].join("\n");

/** A git repo with one 4-line source file, used by the multi-host tests. */
export async function provideOrdersRepo(t: TestContext): Promise<TempDir> {
  const dir = await provideTempDir(t);
  await dir.write("src/orders.ts", ORDERS_TS);
  await dir.write(".gitignore", ".mortin/\n");
  initGitRepo(dir.dir);
  return dir;
}
