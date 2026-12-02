/** §17 benchmark vocabulary, shared by the runner, drivers and report. */

export const ARMS = ["baseline", "nofp", "full"] as const;
export type ArmName = (typeof ARMS)[number];

export function isArm(value: string): value is ArmName {
  return (ARMS as readonly string[]).includes(value);
}

export interface BenchFixture {
  id: string;
  prompt: string;
  /** Repo-relative setup patch, applied to the fresh worktree. */
  setup: string;
  /** Command run inside the worktree; exit 0 means the bug is fixed. */
  verify: string;
  /** Repo-relative test file, kept as a fixture artifact. */
  verify_test: string;
  expected_root_cause: string;
  expected_files: string[];
}

export interface AttemptMetrics {
  tests_pass: number;
  files_touched: number;
  lines_added: number;
  lines_removed: number;
  tokens_input: number;
  tokens_output: number;
  reads_total: number;
  remember_calls: number;
  auto_drawers: number;
  reads_avoided: number;
  injections: number;
  injection_tokens: number;
  compactions: number;
  root_cause_correct: number;
  duration_ms: number;
}

export interface AttemptRecord {
  attempt: number;
  workdir: string;
  driver: string;
  measured: boolean;
  verify_exit: number;
  verify_tail: string;
  metrics: AttemptMetrics;
  error?: string;
}

export interface BenchRunRow {
  run_id: string;
  arm: ArmName;
  task: string;
  driver: string;
  measured: boolean;
  attempts: AttemptRecord[];
}

export interface BenchSummary {
  run: string;
  driver: string;
  measured: boolean;
  rows: BenchRunRow[];
  report_path: string | null;
  results_path: string;
}
