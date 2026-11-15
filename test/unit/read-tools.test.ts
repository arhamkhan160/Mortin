import assert from "node:assert/strict";
import { test } from "node:test";
import { openVault } from "../../src/core/db.ts";
import { readCode, ReadToolError, searchCode } from "../../src/capture/read-tools.ts";
import type { ToolDeps } from "../../src/tools/context.ts";
import { DEFAULT_CONFIG, type MortinConfig } from "../../src/plugin/config.ts";
import { initGitRepo, provideTempDir } from "../helpers.ts";

async function setup(t: Parameters<typeof provideTempDir>[0], config: Partial<MortinConfig> = {}) {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  const deps: ToolDeps = {
    db: vault.db,
    root: dir.dir,
    config: { ...DEFAULT_CONFIG, ...config },
    task_id: "ses_read",
    session_id: "ses_read",
  };
  return { dir, vault, deps };
}

function accessRows(deps: ToolDeps): number {
  return Number(
    deps.db.all<{ n: number }>("SELECT COUNT(*) AS n FROM access WHERE task_id = ?", "ses_read")[0]?.n,
  );
}

test("read_code returns the default window, records one access row and reports truncation", async (t) => {
  const { dir, vault, deps } = await setup(t);
  try {
    const lines = Array.from({ length: 450 }, (_, i) => `line ${i + 1}`);
    await dir.write("src/long.ts", `${lines.join("\n")}\n`);

    const output = await readCode(deps, { file: "src/long.ts" });
    assert.equal(output.file, "src/long.ts");
    assert.equal(output.line_start, 1);
    assert.equal(output.line_end, 400);
    assert.equal(output.total_lines, 450);
    assert.equal(output.truncated, true);
    assert.match(output.text, /^1: line 1\n/);
    assert.match(output.text, /\n400: line 400$/);
    assert.equal(accessRows(deps), 1, "one access row per read, not per line");

    const row = deps.db.all<{ path: string; line_start: number; line_end: number; action: string }>(
      "SELECT path, line_start, line_end, action FROM access",
    )[0]!;
    assert.deepEqual({ ...row }, { path: "src/long.ts", line_start: 1, line_end: 400, action: "read" });

    const tail = await readCode(deps, { file: "src/long.ts", offset: 430, limit: 100 });
    assert.equal(tail.line_start, 430);
    assert.equal(tail.line_end, 450);
    assert.equal(tail.truncated, false);
    assert.match(tail.text, /^430: line 430\n/);
    assert.equal(accessRows(deps), 2);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("read_code clamps offset and limit and rejects bad input", async (t) => {
  const { dir, vault, deps } = await setup(t);
  try {
    await dir.write("src/a.ts", "one\ntwo\nthree\n");
    const clamped = await readCode(deps, { file: "src/a.ts", offset: -5, limit: 0 });
    assert.equal(clamped.line_start, 1);
    assert.equal(clamped.line_end, 1);
    assert.equal(clamped.text, "1: one");

    const all = await readCode(deps, { file: "src/a.ts", limit: 99_999 });
    assert.equal(all.line_end, 3);
    assert.equal(all.truncated, false);

    await assert.rejects(() => readCode(deps, { file: "" }), ReadToolError);
    await assert.rejects(() => readCode(deps, { file: "missing.ts" }), /cannot read/);
    await assert.rejects(() => readCode(deps, { file: "../outside.ts" }), /outside the repository root/);
    await assert.rejects(
      () => readCode(deps, { file: "src/a.ts", offset: 4 }),
      /offset 4 is beyond the end/,
    );
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("read_code handles empty and binary files without caching", async (t) => {
  const { dir, vault, deps } = await setup(t);
  try {
    await dir.write("src/empty.ts", "");
    const empty = await readCode(deps, { file: "src/empty.ts" });
    assert.equal(empty.line_start, 0);
    assert.equal(empty.line_end, 0);
    assert.equal(empty.text, "(file is empty)");
    assert.equal(accessRows(deps), 1, "the empty read is still an access row");

    await dir.write("src/binary.bin", "abc\u0000def");
    await assert.rejects(() => readCode(deps, { file: "src/binary.bin" }), /binary/);

    await dir.write("src/a.ts", "before\n");
    assert.equal((await readCode(deps, { file: "src/a.ts" })).text, "1: before");
    await dir.write("src/a.ts", "after\n");
    assert.equal((await readCode(deps, { file: "src/a.ts" })).text, "1: after");
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("search_code falls back to a bounded deterministic JS walk outside git", async (t) => {
  const { dir, vault, deps } = await setup(t);
  try {
    await dir.write("src/b.ts", "const needle = 1;\nconst other = 2;\n");
    await dir.write("src/a.ts", "const needle = 3;\n");
    await dir.write("node_modules/skip.ts", "const needle = 4;\n");

    const output = await searchCode(deps, { pattern: "needle" });
    assert.deepEqual(
      output.matches.map((m) => `${m.file}:${m.line}`),
      ["src/a.ts:1", "src/b.ts:1"],
      "sorted by path, ignored directories skipped",
    );
    assert.equal(output.truncated, false);

    const rows = deps.db.all<{ path: string }>("SELECT path FROM access WHERE action = 'search' ORDER BY path");
    assert.deepEqual(rows.map((r) => r.path), ["src/a.ts", "src/b.ts"]);
    assert.equal(accessRows(deps), 2, "one access row per matched file");
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("search_code truncates at max_results and records only returned files", async (t) => {
  const { dir, vault, deps } = await setup(t);
  try {
    await dir.write("src/a.ts", "hit\nhit\n");
    await dir.write("src/b.ts", "hit\n");
    await dir.write("src/c.ts", "hit\n");

    const output = await searchCode(deps, { pattern: "hit", max_results: 2 });
    assert.equal(output.matches.length, 2);
    assert.equal(output.truncated, true);
    assert.deepEqual(output.files, ["src/a.ts"]);
    const rows = deps.db.all<{ path: string; line_start: number; line_end: number }>(
      "SELECT path, line_start, line_end FROM access WHERE action = 'search'",
    );
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ path: "src/a.ts", line_start: 1, line_end: 2 }]);

    await assert.rejects(() => searchCode(deps, { pattern: "" }), ReadToolError);
    await assert.rejects(() => searchCode(deps, { pattern: "hit", path: "../" }), /outside/);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("search_code uses git grep, including untracked files", async (t) => {
  const { dir, vault, deps } = await setup(t);
  try {
    await dir.write("src/tracked.ts", "const marker = 'tracked';\n");
    initGitRepo(dir.dir);
    await dir.write("src/untracked.ts", "const marker = 'untracked';\n");

    const output = await searchCode(deps, { pattern: "marker" });
    assert.deepEqual(output.files, ["src/tracked.ts", "src/untracked.ts"]);
    assert.equal(output.matches.length, 2);
    assert.equal(output.truncated, false);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});
