import assert from "node:assert/strict";
import { test } from "node:test";
import { rankDrawers } from "../../../src/inject/rank.ts";
import type { Drawer } from "../../../src/core/drawers.ts";

function drawer(id: string, updated_at: number): Drawer {
  return {
    id,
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
    confidence: 0.5,
    created_at: 1,
    updated_at,
  };
}

test("the newer drawer ranks first when all else is equal", () => {
  const older = drawer("d-0001", 1_000);
  const newer = drawer("d-0002", 2_000);
  const ranked = rankDrawers([older, newer], { files: new Set(), symbols: new Set() });
  assert.equal(ranked[0]?.id, "d-0002");
});
