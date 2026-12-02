import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openVault } from "../src/core/db.ts";
import { recordMetric } from "../src/meter/record.ts";
import { buildReport, median, renderReportMarkdown } from "../src/meter/report.ts";
import { DRIVER_NAMES, resolveDriver, type DriverOutcome } from "./driver.ts";
import { rootCauseMatches } from "./score.ts";
import {
  ARMS,
  isArm,
  type ArmName,
  type AttemptMetrics,
  type AttemptRecord,
  type BenchFixture,
  type BenchRunRow,
  type BenchSummary,
} from "./types.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.dirname(HERE);

export interface BenchOptions {
  root?: string;
  arm?: ArmName;
  task?: string;
  run?: string;
  driver?: string;
  attempts?: number;
  keepWork?: boolean;
  writeDoc?: boolean;
}

const HELP = `mortin bench — fixtures × arms, unattended

Usage:
  node bench/runner.ts [options]

Options:
  --arm=baseline|nofp|full   one arm (default: all three)
  --task=<fixture-id>        one fixture (default: all)
  --driver=noop|fixture      driver to run (default: noop)
  --attempts=<n>             attempts per cell (default: 3 measured, 1 rehearsal)
  --run=<id>                 run id (default: timestamp)
  --keep-work                keep bench/work/<run>
  --no-doc                   do not rewrite docs/bench.md
  --root=<dir>               repository root (default: this checkout)
  -h, --help

The bundled drivers are rehearsals. A live-model driver must implement the
BenchDriver seam in bench/driver.ts; see docs/bench.md for why it is not
bundled (an authenticated OpenCode session is required).
`;

function parseArgs(argv: readonly string[]): BenchOptions & { help: boolean } {
  const out: BenchOptions & { help: boolean } = { help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--help" || arg === "-h") {
      out.help = true;
      continue;
    }
    if (arg === "--keep-work") {
      out.keepWork = true;
      continue;
    }
    if (arg === "--no-doc") {
      out.writeDoc = false;
      continue;
    }
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    const value = eq >= 0 ? arg.slice(eq + 1) : argv[++i];
    if (value === undefined) throw new Error(`--${key} needs a value`);
    switch (key) {
      case "arm":
        if (!isArm(value)) throw new Error(`--arm must be ${ARMS.join("|")}`);
        out.arm = value;
        break;
      case "task":
        out.task = value;
        break;
      case "run":
        out.run = value;
        break;
      case "driver":
        out.driver = value;
        break;
      case "attempts": {
        const n = Number(value);
        if (!Number.isInteger(n) || n < 1) throw new Error("--attempts must be a positive integer");
        out.attempts = n;
        break;
      }
      case "root":
        out.root = value;
        break;
      default:
        throw new Error(`unknown option --${key}`);
    }
  }
  return out;
}

function git(workdir: string, args: readonly string[]) {
  return spawnSync("git", args, {
    cwd: workdir,
    encoding: "utf8",
    windowsHide: true,
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  });
}

export async function loadFixtures(root: string): Promise<BenchFixture[]> {
  const dir = path.join(root, "bench", "fixtures");
  const entries = await readdir(dir, { withFileTypes: true });
  const fixtures: BenchFixture[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, "fixture.json");
    if (!existsSync(file)) continue;
    const fixture = JSON.parse(await readFile(file, "utf8")) as BenchFixture;
    if (fixture.id !== entry.name) throw new Error(`${file}: id ${fixture.id} != directory ${entry.name}`);
    fixtures.push(fixture);
  }
  return fixtures;
}

async function copyWorktree(root: string, workdir: string): Promise<void> {
  await rm(workdir, { recursive: true, force: true });
  await mkdir(workdir, { recursive: true });
  // Copy top-level entries one at a time: `cp(root, subdirOfRoot)` is rejected
  // before the filter runs, and `bench/work` lives inside the repo.
  const skip = new Set([".git", "node_modules", ".mortin"]);
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (skip.has(entry.name)) continue;
    if (entry.name === "bench") {
      // Fixtures are needed by the verify command; work/results are not.
      await cp(path.join(root, "bench", "fixtures"), path.join(workdir, "bench", "fixtures"), {
        recursive: true,
      });
      continue;
    }
    await cp(path.join(root, entry.name), path.join(workdir, entry.name), { recursive: true });
  }
}

/** Fresh copy + baseline commit, then the bug patch, then a second commit. */
async function prepareWorktree(
  root: string,
  fixture: BenchFixture,
  workdir: string,
): Promise<void> {
  await copyWorktree(root, workdir);
  const init = git(workdir, ["init", "-q"]);
  if (init.status !== 0) throw new Error(`git init failed: ${init.stderr}`);
  git(workdir, ["config", "user.email", "bench@mortin.local"]);
  git(workdir, ["config", "user.name", "Mortin Bench"]);
  git(workdir, ["config", "commit.gpgsign", "false"]);
  let added = git(workdir, ["add", "-A"]);
  if (added.status !== 0) throw new Error(`git add failed: ${added.stderr}`);
  let committed = git(workdir, ["commit", "-qm", "bench baseline"]);
  if (committed.status !== 0) throw new Error(`git commit failed: ${committed.stderr}`);

  const patch = path.join(root, fixture.setup);
  const applied = git(workdir, ["apply", "--whitespace=nowarn", patch]);
  if (applied.status !== 0) throw new Error(`setup patch failed: ${applied.stderr.trim()}`);
  added = git(workdir, ["add", "-A"]);
  committed = git(workdir, ["commit", "-qm", "fixture setup"]);
  if (committed.status !== 0) throw new Error(`setup commit failed: ${committed.stderr}`);
}

interface DiffStats {
  files_touched: number;
  lines_added: number;
  lines_removed: number;
}

function diffStats(workdir: string): DiffStats {
  const names = git(workdir, ["diff", "--name-only", "HEAD"]);
  const numstat = git(workdir, ["diff", "--numstat", "HEAD"]);
  let files = 0;
  let added = 0;
  let removed = 0;
  for (const line of (names.stdout ?? "").split(/\r?\n/)) if (line.trim()) files++;
  for (const line of (numstat.stdout ?? "").split(/\r?\n/)) {
    const [a, r] = line.split("\t");
    if (a !== undefined && /^\d+$/.test(a)) added += Number(a);
    if (r !== undefined && /^\d+$/.test(r)) removed += Number(r);
  }
  return { files_touched: files, lines_added: added, lines_removed: removed };
}

interface VaultMetrics {
  reads_total: number;
  remember_calls: number;
  auto_drawers: number;
  reads_avoided: number;
  injections: number;
  injection_tokens: number;
  compactions: number;
  verify_candidates: number;
}

const EMPTY_VAULT_METRICS: VaultMetrics = {
  reads_total: 0,
  remember_calls: 0,
  auto_drawers: 0,
  reads_avoided: 0,
  injections: 0,
  injection_tokens: 0,
  compactions: 0,
  verify_candidates: 0,
};

/** Read-only: if the plugin ran in the worktree, its vault holds the evidence. */
async function vaultMetrics(workdir: string): Promise<VaultMetrics> {
  const file = path.join(workdir, ".mortin", "vault.db");
  if (!existsSync(file)) return EMPTY_VAULT_METRICS;
  const vault = await openVault(file);
  try {
    const count = (sql: string, ...params: unknown[]) =>
      Number(vault.db.all<{ n: number }>(sql, ...params)[0]?.n ?? 0);
    return {
      reads_total: count("SELECT COUNT(*) AS n FROM access WHERE action = 'read'"),
      remember_calls: count("SELECT COUNT(*) AS n FROM metric WHERE name = 'remember'"),
      auto_drawers: count("SELECT COUNT(*) AS n FROM drawer WHERE source = 'auto'"),
      // §17.4: recall hits on files not read this turn. The v1 recall tool does
      // not yet record that split, so this stays 0 and the report shows 0.
      reads_avoided: 0,
      injections: count("SELECT COUNT(*) AS n FROM metric WHERE name = 'injection_tokens'"),
      injection_tokens: count(
        "SELECT COALESCE(SUM(value), 0) AS n FROM metric WHERE name = 'injection_tokens'",
      ),
      compactions: count("SELECT COUNT(*) AS n FROM metric WHERE name = 'compactions'"),
      verify_candidates: count(
        "SELECT COALESCE(SUM(value), 0) AS n FROM metric WHERE name = 'verify_candidates'",
      ),
    };
  } finally {
    vault.db.close();
  }
}

function runVerify(workdir: string, command: string): { exit: number; tail: string } {
  const [cmd, ...args] = command.split(/\s+/).filter(Boolean);  if (!cmd) return { exit: 1, tail: "empty verify command" };
  const result = spawnSync(cmd, args, {
    cwd: workdir,
    encoding: "utf8",
    windowsHide: true,
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return { exit: result.status ?? 1, tail: output.slice(-2000) };
}

async function runAttempt(
  root: string,
  fixture: BenchFixture,
  arm: ArmName,
  driverName: string,
  workdir: string,
  attempt: number,
): Promise<AttemptRecord> {
  const driver = resolveDriver(driverName);
  const started = Date.now();
  let outcome: DriverOutcome = { turns: 0, compactions: 0, transcript: "" };
  let error: string | undefined;
  try {
    await prepareWorktree(root, fixture, workdir);
    outcome = await driver.run({
      root,
      workdir,
      fixture,
      arm,
      prompt: fixture.prompt,
      maxTurns: 60,
      compactionEvery: 8,
    });
    if (outcome.error) error = outcome.error;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }

  const stats = diffStats(workdir);
  const vault = await vaultMetrics(workdir);
  const verified = error === undefined ? runVerify(workdir, fixture.verify) : { exit: 1, tail: error };
  const duration = Date.now() - started;
  const measured = driver.measured;
  const correct =
    measured && verified.exit === 0
      ? rootCauseMatches(outcome.transcript, fixture.expected_root_cause)
      : false;

  const metrics: AttemptMetrics = {
    tests_pass: verified.exit === 0 ? 1 : 0,
    files_touched: stats.files_touched,
    lines_added: stats.lines_added,
    lines_removed: stats.lines_removed,
    tokens_input: outcome.tokens_input ?? 0,
    tokens_output: outcome.tokens_output ?? 0,
    reads_total: vault.reads_total,
    remember_calls: vault.remember_calls,
    auto_drawers: vault.auto_drawers,
    reads_avoided: vault.reads_avoided,
    injections: vault.injections,
    injection_tokens: vault.injection_tokens,
    compactions: Math.max(vault.compactions, outcome.compactions),
    root_cause_correct: correct ? 1 : 0,
    duration_ms: duration,
  };
  return {
    attempt,
    workdir,
    driver: driver.name,
    measured,
    verify_exit: verified.exit,
    verify_tail: verified.tail,
    metrics,
    error,
  };
}

function medianMetrics(attempts: readonly AttemptRecord[]): AttemptMetrics {
  const keys: (keyof AttemptMetrics)[] = [
    "tests_pass",
    "files_touched",
    "lines_added",
    "lines_removed",
    "tokens_input",
    "tokens_output",
    "reads_total",
    "remember_calls",
    "auto_drawers",
    "reads_avoided",
    "injections",
    "injection_tokens",
    "compactions",
    "root_cause_correct",
    "duration_ms",
  ];
  const out = {} as AttemptMetrics;
  for (const key of keys) {
    out[key] = median(attempts.map((a) => a.metrics[key]));
  }
  return out;
}

export async function runBench(options: BenchOptions = {}): Promise<BenchSummary> {
  const root = path.resolve(options.root ?? DEFAULT_ROOT);
  const driverName = options.driver ?? "noop";
  const driver = resolveDriver(driverName);
  if (!DRIVER_NAMES.includes(driverName)) throw new Error(`unknown driver ${driverName}`);
  const fixtures = await loadFixtures(root);
  if (fixtures.length !== 6) {
    throw new Error(`expected 6 fixtures, found ${fixtures.length}`);
  }
  const selected = options.task ? fixtures.filter((f) => f.id === options.task) : fixtures;
  if (selected.length === 0) throw new Error(`no fixture with id ${options.task}`);
  const arms: ArmName[] = options.arm ? [options.arm] : [...ARMS];
  const attempts = options.attempts ?? (driver.measured ? 3 : 1);
  const baseRun = options.run ?? new Date().toISOString().replace(/[:.]/g, "-");
  const workRoot = path.join(root, "bench", "work", baseRun);
  const resultsDir = path.join(root, "bench", "results");
  await mkdir(resultsDir, { recursive: true });
  const resultsVault = path.join(resultsDir, "vault.db");
  const vault = await openVault(resultsVault);
  const rows: BenchRunRow[] = [];

  try {
    for (const arm of arms) {
      for (const fixture of selected) {
        const attemptsOut: AttemptRecord[] = [];
        for (let n = 1; n <= attempts; n++) {
          const workdir = path.join(workRoot, arm, fixture.id, `a${n}`);
          const record = await runAttempt(root, fixture, arm, driverName, workdir, n);
          attemptsOut.push(record);
          if (record.error) console.warn(`[bench] ${arm}/${fixture.id}/a${n}: ${record.error}`);
          console.log(
            `[bench] ${arm}/${fixture.id}/a${n}: tests_pass=${record.metrics.tests_pass} ` +
              `files=${record.metrics.files_touched} ms=${record.metrics.duration_ms}`,
          );
        }
        const runId = `${baseRun}/${arm}/${fixture.id}`;
        const aggregate = medianMetrics(attemptsOut);
        const meta = {
          arm,
          task: fixture.id,
          driver: driver.name,
          measured: driver.measured,
          attempts,
          expected_files: fixture.expected_files,
        };
        recordMetric(vault.db, {
          run_id: runId,
          name: "bench_run",
          value: 1,
          meta,
        });
        for (const [name, value] of Object.entries(aggregate)) {
          if (!driver.measured && name === "root_cause_correct") continue;
          recordMetric(vault.db, {
            run_id: runId,
            name,
            value,
            meta,
          });
        }
        rows.push({
          run_id: runId,
          arm,
          task: fixture.id,
          driver: driver.name,
          measured: driver.measured,
          attempts: attemptsOut,
        });
      }
    }

    const data = buildReport(vault.db, { prefix: `${baseRun}/` });
    const resultsPath = path.join(resultsDir, `${baseRun}.json`);
    await writeFile(
      resultsPath,
      `${JSON.stringify(
        {
          run: baseRun,
          root,
          driver: driver.name,
          measured: driver.measured,
          attempts,
          generated_at: new Date().toISOString(),
          rows: rows.map((row) => ({
            ...row,
            attempts: row.attempts.map((a) => ({
              ...a,
              workdir: path.relative(root, a.workdir).replace(/\\/g, "/"),
            })),
          })),
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    let reportPath: string | null = null;
    if (options.writeDoc !== false) {
      await mkdir(path.join(root, "docs"), { recursive: true });
      const preamble = [
        "# Benchmark results",
        "",
        `- Generated: ${new Date().toISOString()}`,
        `- Run: \`${baseRun}\``,
        `- Driver: \`${driver.name}\` (${driver.measured ? "live model" : "harness rehearsal — not a model result"})`,
        `- Attempts per cell: ${attempts}`,
        `- Command: \`node bench/runner.ts --driver=${driverName}${options.arm ? ` --arm=${options.arm}` : ""}\``,
        "",
        "The table is rendered from the metrics table (`mortin report`), not hand-written.",
        "",
        "",
      ].join("\n");
      reportPath = path.join(root, "docs", "bench.md");
      await writeFile(reportPath, `${preamble}${renderReportMarkdown(data)}\n`, "utf8");
    }

    if (!options.keepWork) await rm(workRoot, { recursive: true, force: true });
    return {
      run: baseRun,
      driver: driver.name,
      measured: driver.measured,
      rows,
      report_path: reportPath,
      results_path: resultsPath,
    };
  } finally {
    vault.db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      process.stdout.write(HELP);
      process.exitCode = 0;
    } else {
      const summary = await runBench(options);
      process.stdout.write(
        `\n[bench] ${summary.rows.length} cells, driver=${summary.driver} ` +
          `(${summary.measured ? "measured" : "rehearsal"})\n` +
          `[bench] results: ${path.relative(process.cwd(), summary.results_path)}\n` +
          (summary.report_path ? `[bench] report: ${path.relative(process.cwd(), summary.report_path)}\n` : ""),
      );
    }
  } catch (err) {
    process.stderr.write(`[bench] error: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
