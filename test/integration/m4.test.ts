import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openVault } from "../../src/core/db.ts";
import { getDrawer } from "../../src/core/drawers.ts";
import { buildReport } from "../../src/meter/report.ts";
import { DEFAULT_CONFIG, mergeConfig } from "../../src/plugin/config.ts";
import { installMortin } from "../../src/plugin/install.ts";
import { resolveDriver } from "../../bench/driver.ts";
import { runBench } from "../../bench/runner.ts";
import { FakeHost } from "../plugin-host.ts";
import { initGitRepo, provideTempDir, type TempDir } from "../helpers.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * A bench root only needs what the fixture touches: the six fixture
 * directories (so the runner can load all of them) and the one source file the
 * selected fixture patches.
 */
async function benchRoot(dir: TempDir): Promise<void> {
  await mkdir(dir.path("bench"), { recursive: true });
  await cp(path.join(REPO, "bench", "fixtures"), dir.path("bench", "fixtures"), { recursive: true });
  await mkdir(dir.path("src", "inject"), { recursive: true });
  await cp(
    path.join(REPO, "src", "inject", "budget.ts"),
    dir.path("src", "inject", "budget.ts"),
  );
}

test("the fixture driver runs one cell unattended and records an honest rehearsal", async (t) => {
  const dir = await provideTempDir(t);
  await benchRoot(dir);

  const summary = await runBench({
    root: dir.dir,
    arm: "full",
    task: "token-ceil",
    driver: "fixture",
    attempts: 1,
    run: "itest",
  });

  assert.equal(summary.measured, false, "fixture is a rehearsal, not a model result");
  assert.equal(summary.rows.length, 1);
  const cell = summary.rows[0]!;
  assert.equal(cell.run_id, "itest/full/token-ceil");
  assert.equal(cell.attempts.length, 1);
  const metrics = cell.attempts[0]!.metrics;
  assert.equal(metrics.tests_pass, 1, cell.attempts[0]!.verify_tail);
  assert.equal(metrics.files_touched, 1);
  assert.equal(metrics.root_cause_correct, 0, "no model wrote a conclusion");

  assert.ok(existsSync(summary.results_path));
  const results = JSON.parse(await readFile(summary.results_path, "utf8")) as {
    run: string;
    measured: boolean;
    rows: unknown[];
  };
  assert.equal(results.run, "itest");
  assert.equal(results.measured, false);
  assert.equal(results.rows.length, 1);

  assert.ok(summary.report_path);
  const report = await readFile(summary.report_path!, "utf8");
  assert.match(report, /harness rehearsal/);
  assert.match(report, /\| token-ceil \| full \| 1 \| 1 \|/);

  const vault = await openVault(path.join(dir.path("bench", "results"), "vault.db"));
  try {
    const data = buildReport(vault.db, { prefix: "itest/" });
    assert.equal(data.runs.length, 1);
    assert.equal(data.runs[0]!.measured, false);
    assert.equal(data.runs[0]!.metrics.tests_pass, 1);
    assert.equal(
      data.runs[0]!.metrics.root_cause_correct,
      undefined,
      "rehearsals do not record a root-cause score",
    );
  } finally {
    vault.db.close();
  }
});

test("an unknown driver names the seam instead of guessing", () => {
  assert.throws(() => resolveDriver("gpt-live"), /BenchDriver seam/);
});

test("verify.enabled is the nofp switch: fingerprints off, injection on", async (t) => {
  assert.equal(DEFAULT_CONFIG.verify.enabled, true, "the full arm verifies by default");
  assert.equal(mergeConfig(DEFAULT_CONFIG, { verify: { enabled: false } }).verify.enabled, false);
  assert.equal(mergeConfig(DEFAULT_CONFIG, { verify: { enabled: "yes" } }).verify.enabled, true);

  const dir = await provideTempDir(t);
  await dir.write("src/a.ts", "export function alpha() {\n  return 1;\n}\n");
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir, { verify: { enabled: false } });
  const installed = await installMortin(host);
  assert.ok(installed);
  try {
    assert.equal(installed.runtime.config.verify.enabled, false);
    const session = "ses_m4_nofp";
    await host.firePrompt(session, "fix alpha");
    await host.fireContext(host.contextEvent(session));
    const remember = host.currentTools().get("remember");
    assert.ok(remember);
    const result = await remember.execute(
      { claim: "alpha returns one", file: "src/a.ts", symbol: "alpha", status: "verified" },
      { sessionID: session },
    );
    const id = result.metadata?.id as string;

    await dir.write("src/a.ts", "export function alpha() {\n  return 2;\n}\n");
    await host.fireContext(host.contextEvent(session));

    assert.equal(getDrawer(installed.runtime.db, id)?.status, "verified", "nofp never goes stale");
    const verifies = installed.runtime.db.all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM metric WHERE name = 'verify_candidates' AND task_id = ?",
      session,
    )[0]!.n;
    assert.equal(Number(verifies), 0, "the nofp arm does not run verification");
  } finally {
    await installed.cleanup();
  }
});
