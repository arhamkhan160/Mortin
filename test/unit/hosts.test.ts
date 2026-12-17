import assert from "node:assert/strict";
import { readFileSync, symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { provideOrdersRepo } from "../helpers.ts";
import { openVault } from "../../src/core/db.ts";
import { normalizeEvent, HOSTS, type HostName } from "../../src/hosts/events.ts";
import { classifyShell } from "../../src/hosts/shell.ts";
import { repoRelative, runHook } from "../../src/hosts/hook.ts";

interface Case {
  event: string;
  payload: unknown;
  expect: { event: string; tool?: unknown; access?: string; testRun?: number; stdout?: "text" | "context" | ""; full?: boolean };
}

function loadCases(host: HostName, root: string): Case[] {
  const file = path.resolve(import.meta.dirname, "..", "fixtures", "hooks", `${host}.json`);
  const text = readFileSync(file, "utf8").replaceAll("${ROOT}", root.replace(/\\/g, "/"));
  return JSON.parse(text) as Case[];
}

function assertContextSchema(host: HostName, native: string, stdout: string): string {
  const out = JSON.parse(stdout) as any;
  if (host === "copilot") {
    assert.deepEqual(Object.keys(out), ["additionalContext"]);
    return out.additionalContext;
  }
  assert.deepEqual(Object.keys(out), ["hookSpecificOutput"]);
  assert.equal(out.hookSpecificOutput.hookEventName, native);
  assert.equal(typeof out.hookSpecificOutput.additionalContext, "string");
  return out.hookSpecificOutput.additionalContext;
}

// C1: replay each host's payloads through the adapter; assert the canonical
// event, the normalized tool, the access row written and the stdout schema.
for (const host of HOSTS) {
  test(`C1 golden payloads: ${host}`, async (t) => {
    const repo = await provideOrdersRepo(t);
    for (const [i, c] of loadCases(host, repo.dir).entries()) {
      const label = `${host} case ${i} (${c.event})`;
      const result = await runHook({ host, event: c.event, payload: c.payload, root: repo.dir });
      assert.equal(result.event?.event, c.expect.event, label);
      if ("tool" in c.expect) assert.deepEqual(result.event?.tool, c.expect.tool, label);

      const vault = await openVault(repo.path(".mortin", "vault.db"));
      try {
        if (c.expect.access) {
          const row = vault.db.all<{ path: string; line_start: number; line_end: number; host: string }>(
            "SELECT path, line_start, line_end, host FROM access ORDER BY id DESC LIMIT 1",
          )[0];
          assert.equal(`${row?.path}:${row?.line_start}-${row?.line_end}`, c.expect.access, label);
          assert.equal(row?.host, host, `${label}: provenance`);
        }
        if (c.expect.testRun !== undefined) {
          const m = vault.db.all<{ value: number }>("SELECT value FROM metric WHERE name = 'test_run' ORDER BY id DESC LIMIT 1")[0];
          assert.equal(m?.value, c.expect.testRun, label);
        }
      } finally {
        vault.db.close();
      }

      if (c.expect.stdout === "") assert.equal(result.stdout, "", label);
      if (c.expect.stdout === "text") {
        assert.ok(result.stdout.length > 0, label);
        assert.throws(() => JSON.parse(result.stdout), SyntaxError, `${label}: PreCompact output is plain text`);
      }
      if (c.expect.stdout === "context") {
        const context = assertContextSchema(host, c.event, result.stdout);
        assert.match(context, c.expect.full === false ? /<chest-delta>/ : /<chest>/, label);
        assert.match(context, /src\/orders\.ts/, label);
      } else if (result.stdout && result.event && ["session.start", "prompt.submit"].includes(result.event.event)) {
        assertContextSchema(host, c.event, result.stdout);
      }
    }
  });
}

test("unknown events and payloads without a name are ignored", async (t) => {
  const repo = await provideOrdersRepo(t);
  assert.equal(normalizeEvent("claude", "Notification", {}), null);
  assert.equal(normalizeEvent("claude", null, {}), null);
  const result = await runHook({ host: "claude", event: "Stop", payload: {}, root: repo.dir });
  assert.equal(result.stdout, "");
});

test("event names: hosts accept their own casing; payload names work without --event", () => {
  assert.equal(normalizeEvent("copilot", "PostToolUse", {})?.event, "tool.post");
  assert.equal(normalizeEvent("claude", null, { hook_event_name: "UserPromptSubmit" })?.event, "prompt.submit");
  assert.equal(normalizeEvent("gemini", "PreCompact", {}), null, "gemini names it PreCompress");
});

test("shell classifier: read idioms, searches, tests and non-reads", () => {
  assert.deepEqual(classifyShell("cat a.ts b.ts"), [
    { kind: "read", path: "a.ts" },
    { kind: "read", path: "b.ts" },
  ]);
  assert.deepEqual(classifyShell("head -n 20 src/x.ts"), [{ kind: "read", path: "src/x.ts", start: 1, end: 20 }]);
  assert.deepEqual(classifyShell("head -5 x.ts"), [{ kind: "read", path: "x.ts", start: 1, end: 5 }]);
  assert.deepEqual(classifyShell("tail -n 7 x.ts"), [{ kind: "read", path: "x.ts", tail: 7 }]);
  assert.deepEqual(classifyShell("sed -n '10,20p' x.ts"), [{ kind: "read", path: "x.ts", start: 10, end: 20 }]);
  assert.deepEqual(classifyShell("sed -i 's/a/b/' x.ts"), []);
  assert.deepEqual(classifyShell('rg -n "listOrders" src'), [{ kind: "search", pattern: "listOrders", path: "src" }]);
  assert.deepEqual(classifyShell("grep -rn -e foo lib"), [{ kind: "search", pattern: "foo", path: "lib" }]);
  assert.deepEqual(classifyShell("git log | grep fix"), [], "grep on stdin is not a repo search");
  assert.deepEqual(classifyShell("git show HEAD:src/a.ts"), [{ kind: "read", path: "src/a.ts" }]);
  assert.deepEqual(classifyShell("git show abc123:src/a.ts"), [], "other revisions are not the disk file");
  assert.deepEqual(classifyShell("cd src && cat a.ts 2>/dev/null"), [{ kind: "read", path: "a.ts" }]);
  assert.deepEqual(classifyShell("npm test -- --grep x"), [{ kind: "test", cmd: "npm test -- --grep x" }]);
  assert.deepEqual(classifyShell("npm install && py -m pytest -q"), [{ kind: "test", cmd: "py -m pytest -q" }]);
  assert.deepEqual(classifyShell("ls -la && echo hi"), []);
});

test("exec payloads: argv arrays unwrap the shell; string tool args parse", () => {
  const codex = normalizeEvent("codex", "PostToolUse", {
    tool_name: "exec_command",
    tool_input: { command: ["powershell", "-Command", "Get-Content a.ts"] },
  });
  assert.deepEqual(codex?.tool, { kind: "exec", cmd: "Get-Content a.ts", exit: null });
  const copilot = normalizeEvent("copilot", "postToolUse", { toolName: "bash", toolArgs: '{"command":"ls"}' });
  assert.deepEqual(copilot?.tool, { kind: "exec", cmd: "ls", exit: null });
});

test("hooks refuse the sql.js backend: it cannot be shared between processes", async (t) => {
  const repo = await provideOrdersRepo(t);
  const prior = process.env.MORTIN_DB_BACKEND;
  process.env.MORTIN_DB_BACKEND = "sql.js";
  try {
    await assert.rejects(
      runHook({ host: "claude", event: "SessionStart", payload: { session_id: "s", cwd: repo.dir }, root: repo.dir }),
      /sql\.js backend cannot be shared/,
    );
  } finally {
    if (prior === undefined) delete process.env.MORTIN_DB_BACKEND;
    else process.env.MORTIN_DB_BACKEND = prior;
  }
});

test("repoRelative maps a path that reaches the repo through another name (junction, 8.3 short name)", async (t) => {
  const repo = await provideOrdersRepo(t);
  const link = `${repo.dir}-link`;
  symlinkSync(repo.dir, link, "junction");
  t.after(() => import("node:fs").then((fs) => fs.rmSync(link, { force: true })));
  assert.equal(repoRelative(repo.dir, null, path.join(link, "src", "orders.ts")), "src/orders.ts");
  assert.equal(repoRelative(repo.dir, null, path.join(path.dirname(repo.dir), "elsewhere.ts")), null);
});
