import assert from "node:assert/strict";
import { test } from "node:test";
import { openVault } from "../../src/core/db.ts";
import { insertDrawer } from "../../src/core/drawers.ts";
import { ensureTask, updateTask } from "../../src/core/tasks.ts";
import { recordAccess } from "../../src/capture/access.ts";
import { sweepAccess } from "../../src/compaction/sweep.ts";
import { renderSummary } from "../../src/compaction/summary.ts";
import { tokenEstimate } from "../../src/inject/budget.ts";
import { DEFAULT_CONFIG, type MortinConfig } from "../../src/plugin/config.ts";
import { provideTempDir } from "../helpers.ts";

const TASK = "ses_compaction_unit";

async function setup(t: Parameters<typeof provideTempDir>[0], config: Partial<MortinConfig> = {}) {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  const cfg: MortinConfig = { ...DEFAULT_CONFIG, ...config };
  await dir.write("src/a.ts", "export const a = 1;\nexport const b = 2;\n");
  return { dir, vault, cfg };
}

function access(
  vault: Awaited<ReturnType<typeof openVault>>,
  path: string,
  action: "read" | "search" | "edit",
  line: number,
) {
  return recordAccess(vault.db, {
    task_id: TASK,
    session_id: TASK,
    path,
    line_start: line,
    line_end: line,
    action,
  });
}

test("sweep folds unswept access rows into one cumulative fact per file", async (t) => {
  const { dir, vault, cfg } = await setup(t);
  try {
    access(vault, "src/a.ts", "read", 1);
    access(vault, "src/a.ts", "read", 2);
    access(vault, "src/a.ts", "edit", 2);
    access(vault, "src/missing.ts", "read", 1);

    const first = await sweepAccess({
      db: vault.db,
      root: dir.dir,
      config: cfg,
      task_id: TASK,
      session_id: TASK,
    });
    assert.deepEqual(first, { rows: 4, files: 2, created: 2, updated: 0, skipped: 0 });

    const facts = vault.db.all<{ id: string; file: string; claim: string; status: string }>(
      "SELECT id, file, claim, status FROM drawer WHERE task_id = ? AND source = 'auto' AND symbol IS NULL ORDER BY id",
      TASK,
    );
    assert.deepEqual(
      facts.map((f) => [f.file, f.claim, f.status]),
      [
        ["src/a.ts", "src/a.ts was read 2 times and edited 1 times in this task", "verified"],
        ["src/missing.ts", "src/missing.ts was read 1 times and edited 0 times in this task", "verified"],
      ],
      "files are processed in sorted order and unreadable files still fold",
    );
    const unswept = vault.db.all<{ swept: number }>(
      "SELECT swept FROM access WHERE task_id = ?",
      TASK,
    );
    assert.ok(unswept.every((row) => row.swept === 1), "every prior access row is swept");

    access(vault, "src/a.ts", "read", 1);
    const second = await sweepAccess({
      db: vault.db,
      root: dir.dir,
      config: cfg,
      task_id: TASK,
      session_id: TASK,
    });
    assert.deepEqual(second, { rows: 1, files: 1, created: 0, updated: 1, skipped: 0 });
    const aFacts = vault.db.all<{ claim: string }>(
      "SELECT claim FROM drawer WHERE task_id = ? AND file = 'src/a.ts' AND symbol IS NULL",
      TASK,
    );
    assert.equal(aFacts.length, 1, "a second sweep updates the same fact");
    assert.equal(aFacts[0]!.claim, "src/a.ts was read 3 times and edited 1 times in this task");
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("sweep does not mistake an edit anchor for the collapsed fact", async (t) => {
  const { dir, vault, cfg } = await setup(t);
  try {
    insertDrawer(vault.db, {
      task_id: TASK,
      kind: "fact",
      claim: "src/a.ts:1-2 was modified during this task",
      file: "src/a.ts",
      symbol: null,
      line_start: 1,
      line_end: 2,
      fingerprint: "0123456789abcdef",
      status: "verified",
      source: "auto",
    });
    access(vault, "src/a.ts", "read", 1);
    await sweepAccess({ db: vault.db, root: dir.dir, config: cfg, task_id: TASK, session_id: TASK });

    const facts = vault.db.all<{ claim: string }>(
      "SELECT claim FROM drawer WHERE task_id = ? AND file = 'src/a.ts' AND symbol IS NULL ORDER BY id",
      TASK,
    );
    assert.deepEqual(facts.map((f) => f.claim), [
      "src/a.ts:1-2 was modified during this task",
      "src/a.ts was read 1 times and edited 0 times in this task",
    ]);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("summary contains only row-backed sections and is deterministic", async (t) => {
  const { dir, vault, cfg } = await setup(t);
  try {
    ensureTask(vault.db, TASK, "Fix the missing widget");
    updateTask(vault.db, TASK, { next_step: "inspect the dashboard route" });
    insertDrawer(vault.db, {
      task_id: TASK,
      kind: "fact",
      claim: "the dashboard route calls listWidgets",
      file: "src/a.ts",
      symbol: null,
      line_start: 1,
      line_end: 1,
      fingerprint: "aaaaaaaaaaaaaaaa",
      status: "verified",
      source: "model",
    });
    insertDrawer(vault.db, {
      task_id: TASK,
      kind: "fact",
      claim: "the cache returns an empty list",
      file: "src/a.ts",
      symbol: null,
      line_start: 2,
      line_end: 2,
      fingerprint: "bbbbbbbbbbbbbbbb",
      status: "assumed",
      source: "model",
    });
    insertDrawer(vault.db, {
      task_id: TASK,
      kind: "dead_end",
      claim: "adding a second query did not help",
      file: "src/a.ts",
      symbol: null,
      line_start: 1,
      line_end: 1,
      fingerprint: "cccccccccccccccc",
      status: "assumed",
      source: "model",
      why: "the first query is not the source of the empty list",
    });
    insertDrawer(vault.db, {
      task_id: TASK,
      kind: "fact",
      claim: "a is defined at src/a.ts:1",
      file: "src/a.ts",
      symbol: "a",
      line_start: 1,
      line_end: 1,
      fingerprint: "dddddddddddddddd",
      status: "verified",
      source: "auto",
    });
    insertDrawer(vault.db, {
      task_id: TASK,
      kind: "fact",
      claim: "this retired claim must not be rendered",
      file: "src/a.ts",
      symbol: null,
      line_start: 1,
      line_end: 1,
      fingerprint: "eeeeeeeeeeeeeeee",
      status: "retired",
      source: "model",
    });
    access(vault, "src/a.ts", "read", 1);
    access(vault, "src/a.ts", "edit", 1);

    const first = renderSummary(vault.db, TASK, cfg);
    const second = renderSummary(vault.db, TASK, cfg);
    assert.equal(first, second, "same rows produce byte-identical summaries");
    assert.match(first, /^## Task\nFix the missing widget — status open/);
    assert.match(first, /## Verified\n- the dashboard route calls listWidgets  \(src\/a\.ts:1-1\)\n- a is defined at src\/a\.ts:1  \(src\/a\.ts:1-1\)/);
    assert.match(first, /## Assumed \/ open questions\n- the cache returns an empty list  \(src\/a\.ts:2-2\) — needs verification/);
    assert.match(first, /## Already read in this task\n- src\/a\.ts:1  \(1 read, 1 edit\)/);
    assert.match(first, /## Dead ends — do not retry\n- adding a second query did not help  \(why: the first query is not the source of the empty list\)/);
    assert.match(first, /## Next step\ninspect the dashboard route/);
    assert.match(first, /## Counts\ndrawers: 4 total, 2 verified, 2 assumed, 0 stale, 1 auto\naccesses: 2 total, 2 unswept/);
    assert.ok(!first.includes("retired claim"));
    assert.ok(!first.includes(TASK), "no session id leaks into the summary");
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("summary omits empty categories and stays inside compactionBudgetTokens", async (t) => {
  const { dir, vault, cfg } = await setup(t, { compactionBudgetTokens: 80 });
  try {
    ensureTask(vault.db, TASK, "Tiny budget");
    for (let i = 0; i < 40; i++) {
      insertDrawer(vault.db, {
        task_id: TASK,
        kind: "fact",
        claim: `verified claim ${i} ${"detail ".repeat(10)}`,
        file: "src/a.ts",
        symbol: null,
        line_start: 1,
        line_end: 1,
        fingerprint: "aaaaaaaaaaaaaaaa",
        status: "verified",
        source: "model",
      });
    }
    const summary = renderSummary(vault.db, TASK, cfg);
    assert.ok(tokenEstimate(summary) <= 80, `summary is ${tokenEstimate(summary)} tokens`);
    assert.match(summary, /## Counts/);
    assert.doesNotMatch(summary, /## Already read/);
    assert.doesNotMatch(summary, /## Assumed/);
    assert.doesNotMatch(summary, /## Dead ends/);
    assert.doesNotMatch(summary, /## Next step/);
    assert.doesNotMatch(summary, /## Task\n\n/);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});
