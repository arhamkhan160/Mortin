import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { provideOrdersRepo, ORDERS_TS } from "../helpers.ts";
import { openVault } from "../../src/core/db.ts";
import { runHook } from "../../src/hosts/hook.ts";
import { createMcpServer } from "../../src/hosts/mcp.ts";

const CLI = path.resolve(import.meta.dirname, "..", "..", "src", "cli", "index.ts");
const SRC = path.resolve(import.meta.dirname, "..", "..", "src");

function runCliHook(args: string[], stdin: string, cwd: string) {
  const started = performance.now();
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, input: stdin, encoding: "utf8", windowsHide: true, timeout: 60_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", ms: performance.now() - started };
}

// C4: write in host A, read in host B, edit in host C: B and C both see it go stale.
test("C4 cross-host handoff: claude writes, codex reads, gemini edits, everyone sees stale", async (t) => {
  const repo = await provideOrdersRepo(t);
  const root = repo.dir;
  const hook = (host: "claude" | "codex" | "gemini", event: string, payload: Record<string, unknown>) =>
    runHook({ host, event, payload: { cwd: root, ...payload }, root }).then((r) => r.context);

  await hook("claude", "SessionStart", { session_id: "A" });
  const claude = await createMcpServer({ root, host: "claude" });
  try {
    const out = (await claude.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "mortin_remember", arguments: { claim: "refund window is 30 days", file: "src/orders.ts", line_start: 4, line_end: 4, status: "verified", shared: true } },
    })) as any;
    assert.equal(out.result.isError, false, out.result.content[0].text);
  } finally {
    claude.close();
  }

  // Host B reads the file through its shell; its next prompt shows the drawer, tagged.
  await hook("codex", "SessionStart", { session_id: "B" });
  await hook("codex", "PostToolUse", { session_id: "B", tool_name: "exec_command", tool_input: { command: "cat src/orders.ts" } });
  const b1 = await hook("codex", "UserPromptSubmit", { session_id: "B", prompt: "refunds" });
  assert.match(b1 ?? "", /refund window is 30 days .*\[from claude\]/);
  const id = /\[(d-\d+)\] refund window/.exec(b1 ?? "")![1]!;

  // Host C reads it too, then edits the anchored line.
  await hook("gemini", "AfterTool", { session_id: "C", tool_name: "read_file", tool_input: { absolute_path: repo.path("src", "orders.ts") } });
  const c1 = await hook("gemini", "BeforeAgent", { session_id: "C", prompt: "shorten window" });
  assert.match(c1 ?? "", new RegExp(`\\[${id}\\] refund window`));
  await writeFile(repo.path("src", "orders.ts"), ORDERS_TS.replace("30", "14"), "utf8");
  await hook("gemini", "AfterTool", { session_id: "C", tool_name: "replace", tool_input: { file_path: repo.path("src", "orders.ts") } });

  const c2 = await hook("gemini", "BeforeAgent", { session_id: "C", prompt: "next" });
  const b2 = await hook("codex", "UserPromptSubmit", { session_id: "B", prompt: "next" });
  for (const text of [c2, b2]) {
    assert.match(text ?? "", /<chest-delta>/);
    assert.match(text ?? "", new RegExp(`no longer valid[\\s\\S]*\\[${id}\\] (stale|suspect)`));
  }
});

test("hook CLI: host JSON in, host JSON out; bad input never fails the host", async (t) => {
  const repo = await provideOrdersRepo(t);
  const read = JSON.stringify({ session_id: "cli", cwd: repo.dir, hook_event_name: "PostToolUse", tool_name: "Read", tool_input: { file_path: repo.path("src", "orders.ts") } });
  const r1 = runCliHook(["hook", "--host", "claude", "--event", "PostToolUse"], read, repo.dir);
  assert.equal(r1.status, 0, r1.stderr);
  assert.equal(r1.stdout, "");
  const start = JSON.stringify({ session_id: "cli", cwd: repo.dir, hook_event_name: "SessionStart", source: "startup" });
  const r2 = runCliHook(["hook", "--host", "claude", "--event", "SessionStart"], start, repo.dir);
  assert.equal(r2.status, 0, r2.stderr);
  const out = JSON.parse(r2.stdout);
  assert.equal(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.hookSpecificOutput.additionalContext, /src\/orders\.ts:1-4/);

  const bad = runCliHook(["hook", "--host", "claude", "--event", "SessionStart"], "{ not json", repo.dir);
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, "");
  assert.match(bad.stderr, /hook skipped/);
});

test("MCP server over stdio: initialize, list tools, read through mortin_read", async (t) => {
  const repo = await provideOrdersRepo(t);
  const child = spawn(process.execPath, [CLI, "mcp", "--host", "claude", "--root", repo.dir], { windowsHide: true });
  const replies = new Map<number, any>();
  let buffer = "";
  const waiters = new Map<number, (v: any) => void>();
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let nl: number;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      const msg = JSON.parse(buffer.slice(0, nl));
      buffer = buffer.slice(nl + 1);
      replies.set(msg.id, msg);
      waiters.get(msg.id)?.(msg);
    }
  });
  const request = (id: number, method: string, params?: unknown) =>
    new Promise<any>((resolve) => {
      waiters.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  try {
    const init = await request(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    assert.equal(init.result.serverInfo.name, "mortin");
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    const list = await request(2, "tools/list");
    const names = list.result.tools.map((x: { name: string }) => x.name).sort();
    for (const n of ["mortin_dead_end", "mortin_read", "mortin_recall", "mortin_remember", "mortin_search", "mortin_verify", "mortin_why"]) {
      assert.ok(names.includes(n), n);
    }
    const read = await request(3, "tools/call", { name: "mortin_read", arguments: { file: "src/orders.ts", limit: 2 } });
    assert.equal(read.result.isError, false);
    assert.match(read.result.content[0].text, /^1: export function listOrders/);
    const missing = await request(4, "tools/call", { name: "nope", arguments: {} });
    assert.equal(missing.error.code, -32602);
  } finally {
    child.stdin.end();
    await new Promise((resolve) => child.on("close", resolve));
  }
  const vault = await openVault(repo.path(".mortin", "vault.db"));
  try {
    const row = vault.db.all<{ path: string; line_end: number; host: string }>("SELECT path, line_end, host FROM access")[0];
    assert.deepEqual({ ...row }, { path: "src/orders.ts", line_end: 2, host: "claude" });
  } finally {
    vault.db.close();
  }
});

// C6: hook cold start as a ratio to bare `node` startup on the same machine.
test("C6 hook latency: cold-start p95 stays within a fixed ratio of node startup", async (t) => {
  const repo = await provideOrdersRepo(t);
  const runs = 5;
  const calib: number[] = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    spawnSync(process.execPath, ["-e", "0"], { windowsHide: true });
    calib.push(performance.now() - s);
  }
  const payload = JSON.stringify({ session_id: "lat", cwd: repo.dir, tool_name: "Read", tool_input: { file_path: repo.path("src", "orders.ts") } });
  const hook: number[] = [];
  for (let i = 0; i < runs; i++) hook.push(runCliHook(["hook", "--host", "claude", "--event", "PostToolUse"], payload, repo.dir).ms);
  const p95 = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!;
  const ratio = p95(hook) / p95(calib);
  t.diagnostic(`node p95 ${p95(calib).toFixed(0)} ms, hook p95 ${p95(hook).toFixed(0)} ms, ratio ${ratio.toFixed(1)}`);
  // ponytail: loose bound to catch regressions (heavy imports), not to certify the 150 ms target.
  // Shared Windows CI runners measured 14x where a dev machine measures ~5x (cold disk, antivirus).
  const limit = process.platform === "win32" ? 20 : 12;
  assert.ok(ratio < limit, `hook cold start is ${ratio.toFixed(1)}x node startup`);
});

const WRITER = (file: string, tag: string, n: number) => `
const { openVault } = await import(${JSON.stringify(pathToFileURL(path.join(SRC, "core", "db.ts")).href)});
const { recordAccess } = await import(${JSON.stringify(pathToFileURL(path.join(SRC, "capture", "access.ts")).href)});
const v = await openVault(${JSON.stringify(file)});
for (let i = 0; i < ${n}; i++) v.db.tx(() => recordAccess(v.db, { task_id: ${JSON.stringify(tag)}, session_id: null, path: "f" + i, action: "read" }));
v.db.close();
`;

// C8: two hosts write one vault at once; a writer killed mid-run leaves a valid vault.
test("C8 concurrency: two processes write one WAL vault; a killed writer leaves it intact", async (t) => {
  const repo = await provideOrdersRepo(t);
  const file = repo.path(".mortin", "vault.db");
  (await openVault(file)).db.close();
  const run = (tag: string, n: number) =>
    spawn(process.execPath, ["--input-type=module", "-e", WRITER(file, tag, n)], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  const done = (child: ReturnType<typeof run>) =>
    new Promise<{ code: number | null; err: string }>((resolve) => {
      let err = "";
      child.stderr!.on("data", (c: Buffer) => (err += c.toString()));
      child.on("close", (code) => resolve({ code, err }));
    });

  const [a, b] = await Promise.all([done(run("a", 200)), done(run("b", 200))]);
  assert.equal(a.code, 0, a.err);
  assert.equal(b.code, 0, b.err);

  const victim = run("killed", 100_000);
  const finished = done(victim);
  await new Promise((resolve) => setTimeout(resolve, 600));
  victim.kill("SIGKILL");
  await finished;

  const vault = await openVault(file);
  try {
    assert.equal(vault.db.all<{ integrity_check: string }>("PRAGMA integrity_check")[0]!.integrity_check, "ok");
    const counts = vault.db.all<{ task_id: string; n: number }>("SELECT task_id, COUNT(*) AS n FROM access GROUP BY task_id ORDER BY task_id");
    assert.equal(counts.find((c) => c.task_id === "a")?.n, 200);
    assert.equal(counts.find((c) => c.task_id === "b")?.n, 200);
  } finally {
    vault.db.close();
  }
});
