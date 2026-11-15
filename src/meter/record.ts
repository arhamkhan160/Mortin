import type { Db } from "../core/db.ts";

export interface MetricInput {
  name: string;
  value?: number;
  meta?: unknown;
  task_id?: string | null;
  session_id?: string | null;
  run_id?: string | null;
  at?: number;
}

/** Every recorded number lives in one table so `mortin report` stays honest. */
export function recordMetric(db: Db, metric: MetricInput): void {
  try {
    db.run(
      "INSERT INTO metric (task_id, session_id, run_id, name, value, meta, at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      metric.task_id ?? null,
      metric.session_id ?? null,
      metric.run_id ?? null,
      metric.name,
      metric.value ?? 1,
      metric.meta === undefined ? null : JSON.stringify(metric.meta),
      metric.at ?? Date.now(),
    );
  } catch {
    /* metrics must never break the caller */
  }
}

export interface MetricRow {
  name: string;
  value: number;
  meta: string | null;
  at: number;
}
