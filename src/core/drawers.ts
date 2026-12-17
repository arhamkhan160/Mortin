import type { Db } from "./db.ts";
import { provenance } from "./provenance.ts";

export const DRAWER_KINDS = [
  "fact",
  "gotcha",
  "dead_end",
  "hypothesis",
  "plan",
  "architecture",
  // "X is defined in this file": checked by looking the symbol up, not by comparing bytes.
  "exists",
] as const;
export type DrawerKind = (typeof DRAWER_KINDS)[number];

export const DRAWER_STATUSES = ["verified", "assumed", "stale", "suspect", "retired"] as const;
export type DrawerStatus = (typeof DRAWER_STATUSES)[number];

export type DrawerSource = "auto" | "model";

/**
 * A dead end recorded without files still needs an anchor column (NOT NULL).
 * This sentinel is never read from disk and never goes stale mechanically;
 * it retires only when its task closes.
 */
export const TASK_SENTINEL = "(task)";

export const MAX_CLAIM_CHARS = 160;

export interface Drawer {
  id: string;
  task_id: string | null;
  kind: DrawerKind;
  claim: string;
  file: string;
  symbol: string | null;
  line_start: number;
  line_end: number;
  fingerprint: string;
  commit_hash: string | null;
  status: DrawerStatus;
  source: DrawerSource;
  confidence: number;
  created_at: number;
  updated_at: number;
  /** Provenance (§7.5); null for rows written before multi-host. */
  host?: string | null;
  agent?: string | null;
}

export interface DrawerVersion {
  id: number;
  drawer_id: string;
  version: number;
  claim: string;
  fingerprint: string;
  status: DrawerStatus;
  why: string;
  at_commit: string | null;
  created_at: number;
}

export interface Edge {
  from_id: string;
  to_id: string;
  rel: "depends_on" | "refutes" | "supports";
}

export interface NewDrawer {
  task_id?: string | null;
  kind: DrawerKind;
  claim: string;
  file: string;
  symbol?: string | null;
  line_start: number;
  line_end: number;
  fingerprint: string;
  commit_hash?: string | null;
  status: DrawerStatus;
  source: DrawerSource;
  confidence?: number;
  depends_on?: readonly string[];
  /** `why` is mandatory for dead ends and also seeds version 1. */
  why?: string;
  at?: number;
}

const HEDGED = /\b(maybe|probably|seems|might)\b/i;

export function isDrawerKind(v: unknown): v is DrawerKind {
  return typeof v === "string" && (DRAWER_KINDS as readonly string[]).includes(v);
}

export function isDrawerStatus(v: unknown): v is DrawerStatus {
  return typeof v === "string" && (DRAWER_STATUSES as readonly string[]).includes(v);
}

export function validateClaim(claim: unknown): string[] {
  const errors: string[] = [];
  if (typeof claim !== "string" || claim.trim().length === 0) {
    errors.push("claim must be a non-empty sentence");
    return errors;
  }
  const c = claim.trim();
  if (c.length > MAX_CLAIM_CHARS) {
    errors.push(`claim is ${c.length} characters; the cap is ${MAX_CLAIM_CHARS}`);
  }
  const hedge = HEDGED.exec(c);
  if (hedge) {
    errors.push(
      `claim contains hedged language ("${hedge[1]}"); state a falsifiable claim or use kind=hypothesis`,
    );
  }
  return errors;
}

export function drawerRowToDrawer(row: Record<string, unknown>): Drawer {
  return row as unknown as Drawer;
}
export function allocateDrawerId(db: Db): string {
  const n = db.tx(() => {
    const rows = db.all<{ value: number }>("SELECT value FROM counter WHERE name = 'drawer'");
    const next = Number(rows[0]?.value ?? 0) + 1;
    if (rows.length === 0) {
      db.run("INSERT INTO counter (name, value) VALUES ('drawer', ?)", next);
    } else {
      db.run("UPDATE counter SET value = ? WHERE name = 'drawer'", next);
    }
    return next;
  });
  return `d-${String(n).padStart(4, "0")}`;
}

export function insertDrawer(db: Db, input: NewDrawer): Drawer {
  const at = input.at ?? Date.now();
  const id = allocateDrawerId(db);
  const drawer: Drawer = {
    id,
    task_id: input.task_id ?? null,
    kind: input.kind,
    claim: input.claim.trim(),
    file: input.file,
    symbol: input.symbol ?? null,
    line_start: input.line_start,
    line_end: input.line_end,
    fingerprint: input.fingerprint,
    commit_hash: input.commit_hash ?? null,
    status: input.status,
    source: input.source,
    confidence: input.confidence ?? (input.status === "verified" ? 1 : 0.5),
    created_at: at,
    updated_at: at,
    host: provenance().host,
    agent: provenance().agent,
  };

  db.tx(() => {
    db.run(
      `INSERT INTO drawer
        (id, task_id, kind, claim, file, symbol, line_start, line_end, fingerprint,
         commit_hash, status, source, confidence, created_at, updated_at, host, agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      drawer.id,
      drawer.task_id,
      drawer.kind,
      drawer.claim,
      drawer.file,
      drawer.symbol,
      drawer.line_start,
      drawer.line_end,
      drawer.fingerprint,
      drawer.commit_hash,
      drawer.status,
      drawer.source,
      drawer.confidence,
      drawer.created_at,
      drawer.updated_at,
      drawer.host,
      drawer.agent,
    );
    // Auto drawers are not versioned: their history is the git history (§8).
    if (drawer.source === "model") {
      appendVersion(db, drawer, input.why ?? "created", at);
    }
    for (const parent of input.depends_on ?? []) {
      db.run("INSERT OR IGNORE INTO edge (from_id, to_id, rel) VALUES (?, ?, 'depends_on')", drawer.id, parent);
    }
  });
  return drawer;
}

export function getDrawer(db: Db, id: string): Drawer | null {
  const rows = db.all<Drawer>("SELECT * FROM drawer WHERE id = ?", id);
  return rows[0] ?? null;
}

export function appendVersion(
  db: Db,
  drawer: Pick<Drawer, "id" | "claim" | "fingerprint" | "status" | "commit_hash">,
  why: string,
  at = Date.now(),
): DrawerVersion {
  const rows = db.all<{ v: number }>(
    "SELECT COALESCE(MAX(version), 0) AS v FROM drawer_version WHERE drawer_id = ?",
    drawer.id,
  );
  const version = Number(rows[0]?.v ?? 0) + 1;
  db.run(
    `INSERT INTO drawer_version
      (drawer_id, version, claim, fingerprint, status, why, at_commit, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    drawer.id,
    version,
    drawer.claim,
    drawer.fingerprint,
    drawer.status,
    why,
    drawer.commit_hash,
    at,
  );
  const inserted = db.all<DrawerVersion>(
    "SELECT * FROM drawer_version WHERE drawer_id = ? AND version = ?",
    drawer.id,
    version,
  );
  return inserted[0] as DrawerVersion;
}

export function listVersions(db: Db, id: string): DrawerVersion[] {
  return db.all<DrawerVersion>(
    "SELECT * FROM drawer_version WHERE drawer_id = ? ORDER BY version ASC",
    id,
  );
}

export interface MechanicalPatch {
  status?: DrawerStatus;
  claim?: string;
  fingerprint?: string;
  line_start?: number;
  line_end?: number;
  symbol?: string | null;
  commit_hash?: string | null;
  updated_at?: number;
}

/** Mechanical updates never write a drawer_version row (§8, §9.5). */
export function updateMechanical(db: Db, id: string, patch: MechanicalPatch): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  if (patch.status !== undefined) {
    sets.push("status = ?");
    values.push(patch.status);
  }
  if (patch.claim !== undefined) {
    sets.push("claim = ?");
    values.push(patch.claim.trim());
  }
  if (patch.fingerprint !== undefined) {
    sets.push("fingerprint = ?");
    values.push(patch.fingerprint);
  }
  if (patch.line_start !== undefined) {
    sets.push("line_start = ?");
    values.push(patch.line_start);
  }
  if (patch.line_end !== undefined) {
    sets.push("line_end = ?");
    values.push(patch.line_end);
  }
  if (patch.symbol !== undefined) {
    sets.push("symbol = ?");
    values.push(patch.symbol);
  }
  if (patch.commit_hash !== undefined) {
    sets.push("commit_hash = ?");
    values.push(patch.commit_hash);
  }
  sets.push("updated_at = ?");
  values.push(patch.updated_at ?? Date.now());
  values.push(id);
  db.run(`UPDATE drawer SET ${sets.join(", ")} WHERE id = ?`, ...values);
}

export interface DrawerFilter {
  query?: string;
  file?: string;
  symbol?: string;
  kind?: string;
  status?: string;
  source?: string;
  task_id?: string | null;
  /** `true` selects repo drawers only (task_id IS NULL). */
  repoOnly?: boolean;
  limit?: number;
}

export function queryDrawers(db: Db, filter: DrawerFilter = {}): Drawer[] {
  const where: string[] = [];
  const values: unknown[] = [];
  if (filter.query !== undefined && filter.query.length > 0) {
    where.push("claim LIKE ?");
    values.push(`%${filter.query}%`);
  }
  if (filter.file !== undefined) {
    where.push("file = ?");
    values.push(filter.file);
  }
  if (filter.symbol !== undefined) {
    where.push("symbol = ?");
    values.push(filter.symbol);
  }
  if (filter.kind !== undefined) {
    where.push("kind = ?");
    values.push(filter.kind);
  }
  if (filter.status !== undefined) {
    where.push("status = ?");
    values.push(filter.status);
  }
  if (filter.source !== undefined) {
    where.push("source = ?");
    values.push(filter.source);
  }
  if (filter.repoOnly) {
    where.push("task_id IS NULL");
  } else if (filter.task_id === null) {
    where.push("task_id IS NULL");
  } else if (filter.task_id !== undefined) {
    where.push("task_id = ?");
    values.push(filter.task_id);
  }
  const limit = Math.max(1, Math.min(filter.limit ?? 50, 200));
  const sql =
    "SELECT * FROM drawer" +
    (where.length > 0 ? ` WHERE ${where.join(" AND ")}` : "") +
    " ORDER BY id ASC LIMIT ?";
  return db.all<Drawer>(sql, ...values, limit);
}

/** Same-anchor claims that disagree; used only as a warning (§12.1). */
export function findContradictions(
  db: Db,
  input: { file: string; line_start: number; line_end: number; claim: string },
): Drawer[] {
  return db.all<Drawer>(
    `SELECT * FROM drawer
      WHERE file = ? AND status = 'verified' AND claim <> ?
        AND line_start <= ? AND line_end >= ?
      ORDER BY id ASC`,
    input.file,
    input.claim.trim(),
    input.line_end,
    input.line_start,
  );
}

export interface StatusCounts {
  total: number;
  verified: number;
  assumed: number;
  stale: number;
  suspect: number;
  retired: number;
  auto: number;
  model: number;
}

export function statusCounts(db: Db, taskId?: string | null): StatusCounts {
  const where = taskId === undefined ? "" : taskId === null ? " WHERE task_id IS NULL" : " WHERE task_id = ?";
  const values = taskId === undefined || taskId === null ? [] : [taskId];
  const rows = db.all<{
    total: number;
    verified: number;
    assumed: number;
    stale: number;
    suspect: number;
    retired: number;
    auto: number;
    model: number;
  }>(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status = 'verified' THEN 1 ELSE 0 END) AS verified,
       SUM(CASE WHEN status = 'assumed' THEN 1 ELSE 0 END) AS assumed,
       SUM(CASE WHEN status = 'stale' THEN 1 ELSE 0 END) AS stale,
       SUM(CASE WHEN status = 'suspect' THEN 1 ELSE 0 END) AS suspect,
       SUM(CASE WHEN status = 'retired' THEN 1 ELSE 0 END) AS retired,
       SUM(CASE WHEN source = 'auto' THEN 1 ELSE 0 END) AS auto,
       SUM(CASE WHEN source = 'model' THEN 1 ELSE 0 END) AS model
     FROM drawer${where}`,
    ...values,
  );
  const r = rows[0];
  return {
    total: Number(r?.total ?? 0),
    verified: Number(r?.verified ?? 0),
    assumed: Number(r?.assumed ?? 0),
    stale: Number(r?.stale ?? 0),
    suspect: Number(r?.suspect ?? 0),
    retired: Number(r?.retired ?? 0),
    auto: Number(r?.auto ?? 0),
    model: Number(r?.model ?? 0),
  };
}

export function countOpenAssumptions(db: Db, taskId: string | null): number {
  const rows = db.all<{ n: number }>(
    `SELECT COUNT(*) AS n FROM drawer
      WHERE status = 'assumed' AND source = 'model' AND (${taskId === null ? "task_id IS NULL" : "task_id = ?"})`,
    ...(taskId === null ? [] : [taskId]),
  );
  return Number(rows[0]?.n ?? 0);
}

export function listEdges(db: Db, id: string): Edge[] {
  return db.all<Edge>(
    "SELECT * FROM edge WHERE from_id = ? OR to_id = ? ORDER BY rel ASC, from_id ASC, to_id ASC",
    id,
    id,
  );
}
