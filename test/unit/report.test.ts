import assert from "node:assert/strict";
import { test } from "node:test";
import { openVault } from "../../src/core/db.ts";
import { recordMetric } from "../../src/meter/record.ts";
import { buildReport, median, renderReportMarkdown } from "../../src/meter/report.ts";
import { provideTempDir } from "../helpers.ts";

test("median handles odd, even and empty inputs", () => {
  assert.equal(median([]), 0);
  assert.equal(median([5]), 5);
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test("buildReport groups bench rows by run and medians the attempts", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"));
  try {
    const meta = { arm: "full", task: "bug-01", driver: "fixture", measured: false };
    // Two attempts: the median of 1 and 1 is 1; the median of 2 and 4 is 3.
    for (const [files, duration] of [
      [1, 2],
      [1, 4],
    ]) {
      recordMetric(vault.db, { run_id: "run/full/bug-01", name: "bench_run", value: 1, meta });
      recordMetric(vault.db, { run_id: "run/full/bug-01", name: "tests_pass", value: 1, meta });
      recordMetric(vault.db, { run_id: "run/full/bug-01", name: "files_touched", value: files, meta });
      recordMetric(vault.db, { run_id: "run/full/bug-01", name: "duration_ms", value: duration, meta });
    }
    // A plain (non-bench) row still exists in the same table.
    recordMetric(vault.db, { name: "injection_tokens", value: 120 });

    const data = buildReport(vault.db, { now: 42 });
    assert.equal(data.generated_at, 42);
    assert.equal(data.runs.length, 1);
    const run = data.runs[0]!;
    assert.equal(run.run_id, "run/full/bug-01");
    assert.equal(run.arm, "full");
    assert.equal(run.task, "bug-01");
    assert.equal(run.driver, "fixture");
    assert.equal(run.measured, false);
    assert.equal(run.metrics.tests_pass, 1);
    assert.equal(run.metrics.files_touched, 1);
    assert.equal(run.metrics.duration_ms, 3);
    assert.deepEqual(
      data.totals.map((row) => row.name),
      ["injection_tokens"],
      "run-scoped rows do not leak into the name totals",
    );
  } finally {
    vault.db.close();
  }
});

test("buildReport filters by run id and by prefix", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"));
  try {
    for (const [runId, task] of [
      ["a/full/one", "one"],
      ["a/full/two", "two"],
      ["b/full/one", "one"],
    ] as const) {
      recordMetric(vault.db, {
        run_id: runId,
        name: "tests_pass",
        value: 1,
        meta: { arm: "full", task, driver: "fixture", measured: false },
      });
    }
    assert.equal(buildReport(vault.db, { run: "a/full/one" }).runs.length, 1);
    const prefix = buildReport(vault.db, { prefix: "a/" });
    assert.deepEqual(
      prefix.runs.map((run) => run.task),
      ["one", "two"],
    );
    assert.equal(buildReport(vault.db, { prefix: "zzz/" }).runs.length, 0);
  } finally {
    vault.db.close();
  }
});

test("renderReportMarkdown labels rehearsals and hides model-only columns", () => {
  const markdown = renderReportMarkdown({
    generated_at: 0,
    totals: [],
    runs: [
      {
        run_id: "run/full/token-ceil",
        arm: "full",
        task: "token-ceil",
        driver: "fixture",
        measured: false,
        metrics: { tests_pass: 1, files_touched: 1, files_avoided: 9, tokens_input: 500 },
      },
    ],
  });
  assert.match(markdown, /harness rehearsals/);
  assert.match(markdown, /\| token-ceil \| full \| 1 \| 1 \|/);
  assert.match(markdown, /Do not publish a number you did not measure/);
  // `tokens_input` is model-dependent: a rehearsal must not show the 500.
  assert.ok(!markdown.includes("500"));
});

test("renderReportMarkdown falls back to name totals without run rows", () => {
  const markdown = renderReportMarkdown({
    generated_at: 0,
    totals: [{ name: "injection_tokens", count: 3, sum: 300, last: 120 }],
    runs: [],
  });
  assert.match(markdown, /## Mortin metrics/);
  assert.match(markdown, /\| injection_tokens \| 3 \| 300 \| 120 \|/);
});
