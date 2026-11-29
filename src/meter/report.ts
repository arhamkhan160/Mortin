import type { Db } from "../core/db.ts";

/**
 * §18: `mortin report` renders markdown from the metrics table. Bench runs are
 * rows tagged with a `run_id`; ordinary CLI/plugin runs have `run_id = NULL`
 * and are summarised by name instead.
 */
export const BENCH_COLUMNS = [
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
] as const;

const NUMERIC = new Set<string>(BENCH_COLUMNS);

export interface RawMetricRow {
  run_id: string | null;
  name: string;
  value: number;
  meta: string | null;
  at: number;
}

export interface RunSummary {
  run_id: string;
  arm: string | null;
  task: string | null;
  driver: string | null;
  /** False for harness rehearsal drivers (noop/fixture): not a model result. */
  measured: boolean;
  metrics: Record<string, number>;
}

export interface MetricTotal {
  name: string;
  count: number;
  sum: number;
  last: number;
}

export interface ReportData {
  generated_at: number;
  runs: RunSummary[];
  totals: MetricTotal[];
}

function parseMeta(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

const ARM_ORDER: Record<string, number> = { baseline: 0, nofp: 1, full: 2 };

function compareRuns(a: RunSummary, b: RunSummary): number {
  const task = (a.task ?? "").localeCompare(b.task ?? "");
  if (task !== 0) return task;
  const arm = (ARM_ORDER[a.arm ?? ""] ?? 9) - (ARM_ORDER[b.arm ?? ""] ?? 9);
  if (arm !== 0) return arm;
  return a.run_id.localeCompare(b.run_id);
}

/**
 * Every bench row carries `{ arm, task, driver, measured }` in its meta so a
 * report can be rebuilt from the vault alone, even if the results JSON is lost.
 */
export function buildReport(
  db: Db,
  options: { run?: string; prefix?: string; now?: number } = {},
): ReportData {
  let rows: RawMetricRow[];
  if (options.run !== undefined) {
    rows = db.all<RawMetricRow>(
      "SELECT run_id, name, value, meta, at FROM metric WHERE run_id = ? ORDER BY at, id",
      options.run,
    );
  } else if (options.prefix !== undefined) {
    rows = db.all<RawMetricRow>(
      "SELECT run_id, name, value, meta, at FROM metric WHERE run_id LIKE ? ORDER BY at, id",
      `${options.prefix}%`,
    );
  } else {
    rows = db.all<RawMetricRow>(
      "SELECT run_id, name, value, meta, at FROM metric WHERE run_id IS NOT NULL ORDER BY at, id",
    );
  }

  const groups = new Map<string, RawMetricRow[]>();
  for (const row of rows) {
    if (!row.run_id) continue;
    const list = groups.get(row.run_id);
    if (list) list.push(row);
    else groups.set(row.run_id, [row]);
  }

  const runs: RunSummary[] = [];
  for (const [runId, group] of groups) {
    const byName = new Map<string, number[]>();
    let arm: string | null = null;
    let task: string | null = null;
    let driver: string | null = null;
    let measured = true;
    for (const row of group) {
      const meta = parseMeta(row.meta);
      if (arm === null && typeof meta.arm === "string") arm = meta.arm;
      if (task === null && typeof meta.task === "string") task = meta.task;
      if (driver === null && typeof meta.driver === "string") driver = meta.driver;
      if (meta.measured === false) measured = false;
      if (!NUMERIC.has(row.name)) continue;
      const values = byName.get(row.name);
      if (values) values.push(Number(row.value));
      else byName.set(row.name, [Number(row.value)]);
    }
    const metrics: Record<string, number> = {};
    for (const [name, values] of byName) metrics[name] = median(values);
    runs.push({ run_id: runId, arm, task, driver, measured, metrics });
  }
  runs.sort(compareRuns);

  const totals = new Map<string, MetricTotal>();
  for (const row of db.all<RawMetricRow>(
    "SELECT run_id, name, value, meta, at FROM metric WHERE run_id IS NULL ORDER BY at, id",
  )) {
    const current = totals.get(row.name);
    if (current) {
      current.count++;
      current.sum += Number(row.value);
      current.last = Number(row.value);
    } else {
      totals.set(row.name, { name: row.name, count: 1, sum: Number(row.value), last: Number(row.value) });
    }
  }

  return {
    generated_at: options.now ?? Date.now(),
    runs,
    totals: [...totals.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

function cell(value: number | undefined): string {
  if (value === undefined) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function renderReportMarkdown(data: ReportData): string {
  const lines: string[] = [];
  if (data.runs.length === 0) {
    lines.push("## Mortin metrics", "");
    if (data.totals.length === 0) {
      lines.push("No metrics recorded yet.");
      return lines.join("\n");
    }
    lines.push("| metric | count | sum | last |", "|---|---:|---:|---:|");
    for (const t of data.totals) {
      lines.push(`| ${t.name} | ${t.count} | ${cell(t.sum)} | ${cell(t.last)} |`);
    }
    return lines.join("\n");
  }

  const rehearsal = data.runs.filter((r) => !r.measured).length;
  lines.push("## Mortin bench report", "");
  if (rehearsal > 0) {
    lines.push(
      `> ${rehearsal} of ${data.runs.length} runs are harness rehearsals ` +
        "(`driver=noop|fixture`), not model measurements. Their model-dependent " +
        "columns are omitted.",
      "",
    );
  }
  const header = ["task", "arm", ...BENCH_COLUMNS];
  lines.push(`| ${header.join(" | ")} |`);
  lines.push(`|${header.map(() => "---").join("|")}|`);
  const rehearsalColumns = new Set(["tests_pass", "files_touched", "lines_added", "lines_removed", "duration_ms"]);
  for (const run of data.runs) {
    const cells: string[] = [run.task ?? "—", run.arm ?? "—"];
    for (const column of BENCH_COLUMNS) {
      const visible = run.measured || rehearsalColumns.has(column);
      cells.push(visible ? cell(run.metrics[column]) : "—");
    }
    lines.push(`| ${cells.join(" | ")} |`);
  }

  const ablation = renderAblation(data);
  if (ablation.length > 0) {
    lines.push("", "### Ablation (full vs nofp)", "", ...ablation);
  }
  lines.push(
    "",
    "> Do not publish a number you did not measure. Rehearsal rows above exist to prove the harness;",
    "> run `--driver=...` with a live model before quoting the headline claim.",
  );
  return lines.join("\n");
}

function renderAblation(data: ReportData): string[] {
  const measured = data.runs.filter((r) => r.measured && r.task && r.metrics.tests_pass === 1);
  if (measured.length === 0) return [];
  const tasks = [...new Set(measured.map((r) => r.task!))].sort();
  const lines = [
    "| task | full files | nofp files | full tokens_in | nofp tokens_in |",
    "|---|---:|---:|---:|---:|",
  ];
  let any = false;
  for (const task of tasks) {
    const full = measured.find((r) => r.task === task && r.arm === "full");
    const nofp = measured.find((r) => r.task === task && r.arm === "nofp");
    if (!full || !nofp) continue;
    any = true;
    lines.push(
      `| ${task} | ${cell(full.metrics.files_touched)} | ${cell(nofp.metrics.files_touched)} ` +
        `| ${cell(full.metrics.tokens_input)} | ${cell(nofp.metrics.tokens_input)} |`,
    );
  }
  return any ? lines : [];
}
