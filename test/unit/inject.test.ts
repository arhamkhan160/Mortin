import assert from "node:assert/strict";
import { test } from "node:test";
import { openVault } from "../../src/core/db.ts";
import { insertDrawer, type Drawer } from "../../src/core/drawers.ts";
import { recordAccess } from "../../src/capture/access.ts";
import { buildInjection } from "../../src/inject/build.ts";
import { tokenEstimate } from "../../src/inject/budget.ts";
import { rankDrawers, scoreDrawer, turnFiles, turnSymbols } from "../../src/inject/rank.ts";
import {
  READ_BLOCK_FILE_CAP,
  READ_BLOCK_TOKEN_CAP,
  readBlockLines,
  renderChest,
  sanitize,
} from "../../src/inject/render.ts";
import type { ReadFileSummary } from "../../src/capture/access.ts";
import { DEFAULT_CONFIG, type MortinConfig } from "../../src/plugin/config.ts";
import { provideTempDir } from "../helpers.ts";

function drawer(over: Partial<Drawer> & Pick<Drawer, "id">): Drawer {
  return {
    task_id: null,
    kind: "fact",
    claim: "a claim",
    file: "src/a.ts",
    symbol: null,
    line_start: 1,
    line_end: 1,
    fingerprint: "0000000000000000",
    commit_hash: null,
    status: "verified",
    source: "model",
    confidence: 1,
    created_at: 0,
    updated_at: 0,
    ...over,
  };
}

test("tokenEstimate is ceil(chars / 4) and is the only approximation", () => {
  assert.equal(tokenEstimate(""), 0);
  assert.equal(tokenEstimate("a"), 1);
  assert.equal(tokenEstimate("abcd"), 1);
  assert.equal(tokenEstimate("abcde"), 2);
});

test("rank score adds the documented weights", () => {
  const ctx = { files: new Set(["src/a.ts"]), symbols: new Set(["alpha"]) };
  const base = drawer({ id: "d-0001" });
  assert.equal(scoreDrawer(base, { files: new Set(), symbols: new Set() }, 0, 0), 0.5, "recency is 1 when flat");

  const inTurn = scoreDrawer(base, ctx, 0, 10);
  assert.equal(inTurn, 3);
  assert.equal(scoreDrawer(drawer({ id: "d-0001", kind: "hypothesis" }), ctx, 0, 10), 5);
  assert.equal(scoreDrawer(drawer({ id: "d-0001", kind: "dead_end" }), ctx, 0, 10), 5);
  assert.equal(scoreDrawer(drawer({ id: "d-0001", kind: "gotcha" }), ctx, 0, 10), 4.5);
  assert.equal(scoreDrawer(drawer({ id: "d-0001", symbol: "alpha" }), ctx, 0, 10), 4);
  assert.equal(scoreDrawer(drawer({ id: "d-0001", status: "assumed" }), ctx, 0, 10), 2.5);
  assert.equal(scoreDrawer(drawer({ id: "d-0001", source: "auto", symbol: "alpha" }), ctx, 0, 10), 3.7);

  const autoFactOffTurn = drawer({ id: "d-0001", source: "auto" });
  assert.equal(
    scoreDrawer(autoFactOffTurn, { files: new Set(), symbols: new Set() }, 0, 0),
    -0.3,
    "auto facts pay both penalties when the file is not in the turn",
  );
  assert.equal(
    scoreDrawer(autoFactOffTurn, ctx, 0, 10),
    2.7,
    "an in-turn auto fact does not pay the extra -0.5",
  );
});

test("recency scales linearly and ties break by id ascending", () => {
  const old = drawer({ id: "d-0002", updated_at: 0 });
  const fresh = drawer({ id: "d-0001", updated_at: 10 });
  const ctx = { files: new Set<string>(), symbols: new Set<string>() };
  assert.equal(scoreDrawer(fresh, ctx, 0, 10), 0.5);
  assert.equal(scoreDrawer(old, ctx, 0, 10), 0);

  const tied = [drawer({ id: "d-0003" }), drawer({ id: "d-0001" }), drawer({ id: "d-0002" })];
  assert.deepEqual(
    rankDrawers(tied, ctx).map((d) => d.id),
    ["d-0001", "d-0002", "d-0003"],
  );
  assert.deepEqual(
    rankDrawers([...tied].reverse(), ctx).map((d) => d.id),
    ["d-0001", "d-0002", "d-0003"],
    "input order does not affect output",
  );
});

test("turnFiles keeps the most recent distinct paths, capped by the window", () => {
  const paths = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
  assert.deepEqual([...turnFiles(paths, 3)], ["j", "i", "h"]);
  assert.equal(turnFiles(paths, 8).size, 8);
  assert.equal(turnFiles(["a", "a", "a"], 8).size, 1);
  assert.deepEqual([...turnSymbols([null, "alpha", "beta", "alpha"])], ["alpha", "beta"]);
});

test("the read block is capped at 8 files and 150 tokens", () => {
  const entry = (path: string, line_start: number | null, line_end: number | null): ReadFileSummary => ({
    path,
    line_start,
    line_end,
    reads: 1,
    edits: 0,
    last_access: 1,
  });
  const many: ReadFileSummary[] = Array.from({ length: 12 }, (_, i) => entry(`src/f${i}.ts`, 1, 2));
  const shortBlock = readBlockLines(many, { reads: 0, edits: 0, total: 0 });
  assert.equal(shortBlock.files.length, READ_BLOCK_FILE_CAP);
  assert.equal(shortBlock.lines.length, READ_BLOCK_FILE_CAP);
  assert.equal(shortBlock.lines[0], "- src/f0.ts:1-2");

  const long: ReadFileSummary[] = Array.from({ length: 8 }, (_, i) =>
    entry(`src/${"x".repeat(80)}-${i}.ts`, 1, 1),
  );
  const capped = readBlockLines(long, { reads: 0, edits: 0, total: 0 });
  assert.ok(capped.files.length < READ_BLOCK_FILE_CAP, "token cap bites before the file cap");
  assert.ok(capped.files.length > 0);
  for (const line of capped.lines) {
    const estimate = tokenEstimate(
      `read this task (do not re-read unless the fingerprint changed):\n${capped.lines.join("\n")}`,
    );
    assert.ok(estimate <= READ_BLOCK_TOKEN_CAP, `estimate ${estimate} exceeds the read cap`);
    assert.ok(line.startsWith("- "));
  }

  const single = readBlockLines([entry(`src/${"y".repeat(700)}.ts`, 1, 1)], {
    reads: 0,
    edits: 0,
    total: 0,
  });
  assert.deepEqual(single.files, [], "a file that alone blows the cap is not selected");

  const withUnswept = readBlockLines([entry("src/a.ts", null, null)], {
    reads: 1,
    edits: 0,
    total: 1,
  });
  assert.deepEqual(withUnswept.lines, ["- src/a.ts", "- unrecorded: 1 read, 0 edits since last checkpoint"]);
});

test("renderChest emits exactly one chest in documented section order", () => {
  const text = renderChest({
    header: ["task: fix the widget"],
    verified: [drawer({ id: "d-0001", claim: "alpha returns one", file: "src/a.ts", line_start: 1, line_end: 3 })],
    assumed: [drawer({ id: "d-0002", claim: "beta runs first", status: "assumed" })],
    readLines: ["- src/a.ts:1-3"],
    deadEnds: [drawer({ id: "d-0003", kind: "dead_end", claim: "do not retry the cache", file: "(task)" })],
    staleCount: 2,
  });
  assert.equal((text.match(/<chest>/g) ?? []).length, 1);
  assert.equal((text.match(/<\/chest>/g) ?? []).length, 1);
  const order = ["task: fix", "verified:", "[d-0001]", "assumed (needs verification):", "[d-0002]", "read this task", "- src/a.ts:1-3", "dead ends (do not retry):", "[d-0003]", "stale (call verify before trusting): 2"];
  let at = -1;
  for (const part of order) {
    const next = text.indexOf(part);
    assert.ok(next > at, `${part} appears after the previous section`);
    at = next;
  }
  assert.ok(!text.includes("(task):"), "the sentinel is not rendered as an anchor");
  assert.equal(sanitize("  alpha\n\t returns   one "), "alpha returns one");
});

test("buildInjection stays inside budget, logs drops and never emits a second chest", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  const config: MortinConfig = { ...DEFAULT_CONFIG, budgetTokens: 90, verifyCandidatesMax: 0 };
  try {
    recordAccess(vault.db, {
      task_id: "ses_budget",
      session_id: "ses_budget",
      path: "src/a.ts",
      action: "read",
      line_start: 1,
      line_end: 2,
      fingerprint: "aaaaaaaaaaaaaaaa",
    });
    for (let i = 0; i < 6; i++) {
      insertDrawer(vault.db, {
        task_id: "ses_budget",
        kind: "fact",
        claim: `claim ${i} ${"word ".repeat(20)}`,
        file: "src/a.ts",
        line_start: 1,
        line_end: 2,
        fingerprint: "aaaaaaaaaaaaaaaa",
        status: "verified",
        source: "model",
      });
    }

    const result = await buildInjection({
      db: vault.db,
      config,
      taskId: "ses_budget",
      sessionId: "ses_budget",
      turnAccesses: [
        {
          id: 1,
          task_id: "ses_budget",
          session_id: "ses_budget",
          path: "src/a.ts",
          symbol: null,
          line_start: 1,
          line_end: 2,
          fingerprint: "aaaaaaaaaaaaaaaa",
          action: "read",
          swept: 0,
          at: 0,
        },
      ],
    });

    assert.ok(result.text !== null);
    assert.equal((result.text!.match(/<chest>/g) ?? []).length, 1);
    assert.ok(result.tokens <= config.budgetTokens, `tokens ${result.tokens}`);
    assert.equal(result.tokens, tokenEstimate(result.text!));
    assert.ok(result.dropped > 0, "at least one drawer was dropped");
    assert.equal(result.verifyTruncated, 0, "verifyCandidatesMax=0 verifies nothing");

    const tokens = vault.db.all<{ value: number }>(
      "SELECT value FROM metric WHERE name = 'injection_tokens'",
    );
    assert.deepEqual(tokens.map((r) => Number(r.value)), [result.tokens]);
    const dropped = vault.db.all<{ value: number }>(
      "SELECT value FROM metric WHERE name = 'injection_dropped_count'",
    );
    assert.deepEqual(dropped.map((r) => Number(r.value)), [result.dropped]);
    const auto = vault.db.all<{ value: number }>(
      "SELECT value FROM metric WHERE name = 'injection_auto_facts'",
    );
    assert.deepEqual(auto.map((r) => Number(r.value)), [0]);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});
