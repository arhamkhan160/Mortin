process.env.MORTIN_BENCH_NO_RSS = "1";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CASES } from "../../bench/hallucination/cases.ts";
import { buildCaseRepo } from "../../bench/hallucination/run.ts";
import { runWindow, selectArms } from "../../bench/freshness/run.ts";

test("every hallucination case builds a history with claims; Mortin serves none false", async () => {
  const makeArms = selectArms(["mortin-full", "notes"]);
  for (const c of CASES) {
    const dir = mkdtempSync(path.join(os.tmpdir(), `mortin-case-${c.id}-`));
    try {
      const { start, steps } = buildCaseRepo(dir, c);
      const w = await runWindow(dir, c.id, start, steps, 200, makeArms);
      assert.ok(w && w.claims > 0, `${c.id} has claims`);
      assert.equal(w.arms["mortin-full"]!.served_false, 0, `${c.id}: Mortin served a false claim`);
      if (["C04", "C05", "C12", "C13"].includes(c.id)) {
        assert.ok(w.arms["notes"]!.served_false > 0, `${c.id} must contain a change that makes claims false`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    }
  }
});
