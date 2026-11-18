import type { Db } from "../core/db.ts";
import { provenance } from "../core/provenance.ts";

export type AccessAction = "read" | "search" | "edit";

export interface AccessRow {
  id: number;
  task_id: string | null;
  session_id: string | null;
  path: string;
  symbol: string | null;
  line_start: number | null;
  line_end: number | null;
  fingerprint: string | null;
  action: AccessAction;
  swept: number;
  at: number;
}

export interface NewAccess {
  task_id: string | null;
  session_id: string | null;
  path: string;
  symbol?: string | null;
  line_start?: number | null;
  line_end?: number | null;
  fingerprint?: string | null;
  action: AccessAction;
  at?: number;
}

/** The physical record behind "you already read this" (§12.0 capture point 1). */
export function recordAccess(db: Db, input: NewAccess): AccessRow {
  const at = input.at ?? Date.now();
  db.run(
    `INSERT INTO access
      (task_id, session_id, path, symbol, line_start, line_end, fingerprint, action, swept, at, host, agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    input.task_id,
    input.session_id,
    input.path,
    input.symbol ?? null,
    input.line_start ?? null,
    input.line_end ?? null,
    input.fingerprint ?? null,
    input.action,
    at,
    provenance().host,
    provenance().agent,
  );
  const rows = db.all<AccessRow>("SELECT * FROM access WHERE id = (SELECT MAX(id) FROM access)");
  return rows[0] as AccessRow;
}

export function latestAccessId(db: Db, taskId: string | null): number {
  const rows = db.all<{ id: number | null }>(
    "SELECT MAX(id) AS id FROM access WHERE task_id IS ?",
    taskId,
  );
  return Number(rows[0]?.id ?? 0);
}

/** Accesses made since the previous injection: the current turn's tool window. */
export function turnAccesses(db: Db, taskId: string | null, afterId: number): AccessRow[] {
  return db.all<AccessRow>(
    "SELECT * FROM access WHERE task_id IS ? AND id > ? ORDER BY id ASC",
    taskId,
    afterId,
  );
}

export function taskAccesses(db: Db, taskId: string | null): AccessRow[] {
  return db.all<AccessRow>(
    "SELECT * FROM access WHERE task_id IS ? ORDER BY id ASC",
    taskId,
  );
}

export interface ReadFileSummary {
  path: string;
  line_start: number | null;
  line_end: number | null;
  reads: number;
  edits: number;
  last_access: number;
}

/**
 * The already-read set is derived from access rows, never from drawers, so it
 * survives compaction (§10.3). Sorted by most recent access for stable output.
 */
export function alreadyReadFiles(db: Db, taskId: string | null): ReadFileSummary[] {
  const rows = db.all<AccessRow>(
    "SELECT * FROM access WHERE task_id IS ? ORDER BY id ASC",
    taskId,
  );
  const byPath = new Map<string, ReadFileSummary>();
  for (const row of rows) {
    const current = byPath.get(row.path);
    const next: ReadFileSummary = current ?? {
      path: row.path,
      line_start: row.line_start,
      line_end: row.line_end,
      reads: 0,
      edits: 0,
      last_access: row.id,
    };
    if (row.action === "edit") {
      next.edits++;
    } else {
      next.reads++;
      if (row.line_start !== null && (next.line_start === null || row.line_start < next.line_start)) {
        next.line_start = row.line_start;
      }
      if (row.line_end !== null && (next.line_end === null || row.line_end > next.line_end)) {
        next.line_end = row.line_end;
      }
    }
    next.last_access = row.id;
    byPath.set(row.path, next);
  }
  return [...byPath.values()]
    .filter((f) => f.reads > 0)
    .sort((a, b) => (b.last_access !== a.last_access ? b.last_access - a.last_access : a.path < b.path ? -1 : 1));
}

export interface UnsweptCounts {
  reads: number;
  edits: number;
  total: number;
}

export function unsweptCounts(db: Db, taskId: string | null): UnsweptCounts {
  const rows = db.all<{ action: AccessAction; n: number }>(
    "SELECT action, COUNT(*) AS n FROM access WHERE task_id IS ? AND swept = 0 GROUP BY action",
    taskId,
  );
  let reads = 0;
  let edits = 0;
  for (const r of rows) {
    if (r.action === "edit") edits += Number(r.n);
    else reads += Number(r.n);
  }
  return { reads, edits, total: reads + edits };
}

export function countAutoDrawers(db: Db, taskId: string | null): number {
  const rows = db.all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM drawer WHERE task_id IS ? AND source = 'auto'",
    taskId,
  );
  return Number(rows[0]?.n ?? 0);
}
