import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { provideTempDir } from "../helpers.ts";
import { openVault } from "../../src/core/db.ts";
import { insertDrawer } from "../../src/core/drawers.ts";
import { fingerprintRange, splitLines } from "../../src/core/fingerprint.ts";
import { DEFAULT_CONFIG } from "../../src/plugin/config.ts";
import { recallTool } from "../../src/tools/recall.ts";
import type { ToolDeps } from "../../src/tools/context.ts";

const FILE = `export function a() {
  return 1;
}
`;

async function fixture(t: TestContext, backend: "node:sqlite" | "sql.js") {
  const dir = await provideTempDir(t);
  await dir.write("a.ts", FILE);
  const vault = await openVault(dir.path("vault.db"), { backend });
  const lines = splitLines(FILE);
  const deps: ToolDeps = {
    db: vault.db,
    root: dir.dir,
    config: DEFAULT_CONFIG,
    task_id: "t-1",
  };
  const repo = insertDrawer(vault.db, {
    kind: "fact",
    claim: "a returns one",
    file: "a.ts",
    symbol: "a",
    line_start: 1,
    line_end: 3,
    fingerprint: fingerprintRange(lines, 1, 3),
    status: "verified",
    source: "model",
  });
  const task = insertDrawer(vault.db, {
    task_id: "t-1",
    kind: "hypothesis",
    claim: "the bug is in a",
    file: "a.ts",
    symbol: "a",
    line_start: 1,
    line_end: 1,
    fingerprint: fingerprintRange(lines, 1, 1),
    status: "assumed",
    source: "model",
  });
  const otherTask = insertDrawer(vault.db, {
    task_id: "t-2",
    kind: "hypothesis",
    claim: "an unrelated task claim",
    file: "a.ts",
    symbol: "a",
    line_start: 2,
    line_end: 2,
    fingerprint: fingerprintRange(lines, 2, 2),
    status: "assumed",
    source: "model",
  });
  return { dir, deps, repo, task, otherTask, close: () => vault.db.close() };
}

test("recall with a current task returns task drawers plus shared repo drawers", async (t) => {
  const f = await fixture(t, "node:sqlite");
  try {
    const hits = await recallTool(f.deps, {});
    assert.deepEqual(hits.map((h) => h.id).sort(), [f.repo.id, f.task.id].sort());
    assert.equal(hits[0]!.status, "verified");
  } finally {
    f.close();
  }
});

test("recall task=repo excludes task drawers; an explicit task excludes other tasks", async (t) => {
  const f = await fixture(t, "sql.js");
  try {
    const repoOnly = await recallTool(f.deps, { task: "repo" });
    assert.deepEqual(repoOnly.map((h) => h.id), [f.repo.id]);

    const taskOnly = await recallTool(f.deps, { task: "t-2" });
    assert.deepEqual(taskOnly.map((h) => h.id).sort(), [f.repo.id, f.otherTask.id].sort());
  } finally {
    f.close();
  }
});

test("recall filters by claim substring and honours the limit", async (t) => {
  const f = await fixture(t, "node:sqlite");
  try {
    const hits = await recallTool(f.deps, { query: "unrelated", task: "t-2" });
    assert.deepEqual(hits.map((h) => h.id), [f.otherTask.id]);
    const limited = await recallTool(f.deps, { limit: 1 });
    assert.equal(limited.length, 1);
  } finally {
    f.close();
  }
});
