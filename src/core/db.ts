import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fsPath } from "./paths.ts";

const require = createRequire(import.meta.url);

export type BackendName = "bun:sqlite" | "node:sqlite" | "sql.js";

/**
 * The only four operations the rest of the codebase is allowed to use (§7.1).
 * All SQL targets the common subset: `?` parameters, no vendor extensions.
 */
export interface Db {
  exec(sql: string): void;
  run(sql: string, ...params: unknown[]): void;
  all<T>(sql: string, ...params: unknown[]): T[];
  tx<T>(fn: () => T): T;
  readonly backend: BackendName;
  readonly file: string;
  close(): void;
}

type SqlParam = string | number | bigint | Uint8Array | null;

function param(v: unknown): SqlParam {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "bigint") return v;
  if (v instanceof Uint8Array) return v;
  throw new TypeError(`unsupported SQL parameter type: ${typeof v}`);
}

function params(values: readonly unknown[]): SqlParam[] {
  return values.map(param);
}

class NodeSqliteDb implements Db {
  readonly backend: BackendName = "node:sqlite";
  readonly file: string;
  private readonly db: import("node:sqlite").DatabaseSync;
  private depth = 0;

  constructor(file: string, DatabaseSync: typeof import("node:sqlite").DatabaseSync) {
    this.file = file;
    this.db = new DatabaseSync(fsPath(file));
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  run(sql: string, ...values: unknown[]): void {
    this.db.prepare(sql).run(...params(values));
  }

  all<T>(sql: string, ...values: unknown[]): T[] {
    return this.db.prepare(sql).all(...params(values)) as T[];
  }

  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.depth--;
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.depth--;
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* a failed rollback must not mask the original error */
      }
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}

interface BunStatement {
  run(...values: SqlParam[]): unknown;
  all(...values: SqlParam[]): unknown[];
}

interface BunDatabase {
  exec(sql: string): unknown;
  query(sql: string): BunStatement;
  close(): void;
}

class BunSqliteDb implements Db {
  readonly backend: BackendName = "bun:sqlite";
  readonly file: string;
  private readonly db: BunDatabase;
  private depth = 0;

  constructor(file: string, db: BunDatabase) {
    this.file = file;
    this.db = db;
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  run(sql: string, ...values: unknown[]): void {
    this.db.query(sql).run(...params(values));
  }

  all<T>(sql: string, ...values: unknown[]): T[] {
    return this.db.query(sql).all(...params(values)) as T[];
  }

  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.depth--;
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.depth--;
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* keep original error */
      }
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}

interface SqlJsStatement {
  bind(values: SqlParam[]): boolean;
  step(): boolean;
  getAsObject(): Record<string, unknown>;
  free(): void;
}

interface SqlJsDatabase {
  exec(sql: string): unknown;
  run(sql: string, values?: SqlParam[]): unknown;
  prepare(sql: string): SqlJsStatement;
  export(): Uint8Array;
  close(): void;
}

/**
 * sql.js keeps the database in memory; every write is flushed to disk through
 * an atomic temp-file rename so a crash cannot leave a half-written vault.
 */
class SqlJsDb implements Db {
  readonly backend: BackendName = "sql.js";
  readonly file: string;
  private readonly db: SqlJsDatabase;
  private depth = 0;
  private dirty = false;

  constructor(file: string, db: SqlJsDatabase) {
    this.file = file;
    this.db = db;
  }

  private mutate<T>(fn: () => T): T {
    const out = fn();
    this.dirty = true;
    if (this.depth === 0) this.persist();
    return out;
  }

  exec(sql: string): void {
    this.mutate(() => this.db.exec(sql));
  }

  run(sql: string, ...values: unknown[]): void {
    this.mutate(() => this.db.run(sql, params(values)));
  }

  all<T>(sql: string, ...values: unknown[]): T[] {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params(values));
      const rows: T[] = [];
      while (stmt.step()) rows.push(stmt.getAsObject() as T);
      return rows;
    } finally {
      stmt.free();
    }
  }

  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    this.db.run("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.depth--;
      this.db.run("COMMIT");
      this.dirty = true;
      this.persist();
      return out;
    } catch (err) {
      this.depth--;
      try {
        this.db.run("ROLLBACK");
      } catch {
        /* keep original error */
      }
      throw err;
    }
  }

  close(): void {
    if (this.dirty) this.persist();
    this.db.close();
  }

  private persist(): void {
    if (!this.dirty) return;
    const bytes = this.db.export();
    const target = fsPath(this.file);
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, bytes);
    try {
      renameSync(tmp, target);
    } catch {
      // Windows can refuse a replace while another handle is open. Retry once,
      // then fall back to a direct write; the vault is still valid SQLite.
      try {
        unlinkSync(target);
      } catch {
        /* target may not exist */
      }
      try {
        renameSync(tmp, target);
      } catch {
        writeFileSync(target, bytes);
        try {
          unlinkSync(tmp);
        } catch {
          /* ignore */
        }
      }
    }
    this.dirty = false;
  }
}

function readSqlJsFile(file: string): Uint8Array | undefined {
  try {
    return readFileSync(fsPath(file));
  } catch {
    return undefined;
  }
}

async function openNodeSqlite(file: string): Promise<Db> {
  const mod = await import("node:sqlite");
  const db = new NodeSqliteDb(file, mod.DatabaseSync);
  try {
    db.exec("PRAGMA journal_mode = WAL");
    // Several hosts may write one vault (multi-host §7.5): wait instead of failing.
    db.exec("PRAGMA busy_timeout = 5000");
  } catch {
    /* PRAGMA support varies by host; the vault works without WAL */
  }
  return db;
}

const BUN_SQLITE_MODULE = "bun:sqlite";

async function openBunSqlite(file: string): Promise<Db> {
  const mod = (await import(BUN_SQLITE_MODULE)) as {
    Database: new (f: string) => BunDatabase;
  };
  const db = new BunSqliteDb(file, new mod.Database(fsPath(file)));
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");
  } catch {
    /* ignore */
  }
  return db;
}

async function openSqlJs(file: string): Promise<Db> {
  const initSqlJs = (await import("sql.js")).default;
  const wasm = require.resolve("sql.js/dist/sql-wasm.wasm");
  const SQL = await initSqlJs({ locateFile: () => wasm });
  const existing = readSqlJsFile(file);
  const db = new SQL.Database(existing) as unknown as SqlJsDatabase;
  return new SqlJsDb(file, db);
}

export interface OpenOptions {
  /** Force one backend. Used by tests and by the verification harness. */
  backend?: BackendName;
}

/**
 * Backend selection, first match wins (§7.1):
 *   1. bun:sqlite   when running under Bun
 *   2. node:sqlite  Node >= 22.5
 *   3. sql.js       pure WASM, always available
 * `MORTIN_DB_BACKEND` may force a backend for verification.
 */
export async function openDb(file: string, options: OpenOptions = {}): Promise<Db> {
  mkdirSync(path.dirname(fsPath(file)), { recursive: true });
  const forced = options.backend ?? (process.env.MORTIN_DB_BACKEND as BackendName | undefined);

  if (forced === "bun:sqlite") return openBunSqlite(file);
  if (forced === "node:sqlite") return openNodeSqlite(file);
  if (forced === "sql.js") return openSqlJs(file);
  if (forced) throw new Error(`unknown storage backend: ${forced}`);

  const isBun = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
  if (isBun) {
    try {
      return await openBunSqlite(file);
    } catch {
      /* fall through */
    }
  }
  try {
    return await openNodeSqlite(file);
  } catch {
    /* fall through */
  }
  return openSqlJs(file);
}

export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS drawer (
  id           TEXT PRIMARY KEY,
  task_id      TEXT,
  kind         TEXT NOT NULL,
  claim        TEXT NOT NULL,
  file         TEXT NOT NULL,
  symbol       TEXT,
  line_start   INTEGER NOT NULL,
  line_end     INTEGER NOT NULL,
  fingerprint  TEXT NOT NULL,
  commit_hash  TEXT,
  status       TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT 'model',
  confidence   REAL NOT NULL DEFAULT 0.5,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS drawer_version (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  drawer_id   TEXT NOT NULL REFERENCES drawer(id),
  version     INTEGER NOT NULL,
  claim       TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status      TEXT NOT NULL,
  why         TEXT NOT NULL,
  at_commit   TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE(drawer_id, version)
);

CREATE TABLE IF NOT EXISTS edge (
  from_id TEXT NOT NULL,
  to_id   TEXT NOT NULL,
  rel     TEXT NOT NULL,
  PRIMARY KEY (from_id, to_id, rel)
);

CREATE TABLE IF NOT EXISTS access (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     TEXT,
  session_id  TEXT,
  path        TEXT NOT NULL,
  symbol      TEXT,
  line_start  INTEGER,
  line_end    INTEGER,
  fingerprint TEXT,
  action      TEXT NOT NULL,
  swept       INTEGER NOT NULL DEFAULT 0,
  at          INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dirty_path (
  path TEXT PRIMARY KEY,
  at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS task (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  status     TEXT NOT NULL,
  hypothesis TEXT,
  next_step  TEXT,
  created_at INTEGER NOT NULL,
  closed_at  INTEGER
);

-- Allocator for "d-0001" ids. Not part of the §7 data model: ids must never be
-- reused after a task's drawers are deleted, and the drawer table cannot use
-- AUTOINCREMENT with a TEXT primary key.
CREATE TABLE IF NOT EXISTS counter (
  name  TEXT PRIMARY KEY,
  value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS metric (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT,
  session_id TEXT,
  run_id     TEXT,
  name       TEXT NOT NULL,
  value      REAL NOT NULL,
  meta       TEXT,
  at         INTEGER NOT NULL
);

-- Multi-host §7.1: what each host session has already been shown, so a turn
-- injects only the delta. Reset on every full chest.
CREATE TABLE IF NOT EXISTS injected (
  session_id  TEXT NOT NULL,
  drawer_id   TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status      TEXT NOT NULL,
  at          INTEGER NOT NULL,
  PRIMARY KEY (session_id, drawer_id)
);

-- Hook processes are short-lived; this is the per-session state the in-process
-- plugin keeps in memory (turn window, edit signatures, pending resync).
CREATE TABLE IF NOT EXISTS hook_session (
  session_id     TEXT PRIMARY KEY,
  host           TEXT NOT NULL,
  agent          TEXT,
  last_access_id INTEGER NOT NULL DEFAULT 0,
  edit_state     TEXT,
  needs_full     INTEGER NOT NULL DEFAULT 1,
  updated_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drawer_file   ON drawer(file, status);
CREATE INDEX IF NOT EXISTS idx_drawer_task   ON drawer(task_id, status);
CREATE INDEX IF NOT EXISTS idx_drawer_src    ON drawer(source, status);
CREATE INDEX IF NOT EXISTS idx_access_path   ON access(path);
CREATE INDEX IF NOT EXISTS idx_access_swept  ON access(swept);
CREATE INDEX IF NOT EXISTS idx_metric_run    ON metric(run_id, name);
`;

export const SCHEMA_VERSION = 2;

/** v2: provenance columns (§7.5). ADD COLUMN is idempotent only via table_info. */
const PROVENANCE_COLUMNS: readonly [string, string][] = [
  ["drawer", "host"],
  ["drawer", "agent"],
  ["access", "host"],
  ["access", "agent"],
];

function addMissingColumns(db: Db): void {
  for (const [table, column] of PROVENANCE_COLUMNS) {
    const cols = db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
}

export function migrate(db: Db): void {
  db.exec(SCHEMA_SQL);
  addMissingColumns(db);
  // Seed the id allocator from existing rows the first time this build runs.
  const seeded = db.all<{ n: number }>("SELECT COUNT(*) AS n FROM counter WHERE name = 'drawer'");
  if (Number(seeded[0]?.n ?? 0) === 0) {
    db.run(
      `INSERT INTO counter (name, value)
       SELECT 'drawer', (
         SELECT MAX(n) FROM (
           SELECT COALESCE(MAX(CAST(SUBSTR(id, 3) AS INTEGER)), 0) AS n FROM drawer
           UNION ALL
           SELECT COALESCE(MAX(CAST(SUBSTR(drawer_id, 3) AS INTEGER)), 0) AS n FROM drawer_version
         )
       )`,
    );
  }
  try {
    const rows = db.all<{ user_version: number }>("PRAGMA user_version");
    const current = rows[0]?.user_version ?? 0;
    if (current < SCHEMA_VERSION) {
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    }
  } catch {
    /* PRAGMA user_version is standard SQLite; a host that rejects it still has the tables */
  }
}

export interface VaultHandle {
  db: Db;
  file: string;
  backend: BackendName;
}

/**
 * Hooks and the MCP server are separate processes writing one vault (§7.5).
 * sql.js holds an in-memory copy and rewrites the whole file, so concurrent
 * writers silently drop each other's rows: refuse it there.
 */
export async function openSharedVault(file: string): Promise<VaultHandle> {
  const vault = await openVault(file);
  if (vault.backend === "sql.js") {
    vault.db.close();
    throw new Error("the sql.js backend cannot be shared between processes; multi-host needs node:sqlite (Node >= 22.5) or bun:sqlite");
  }
  return vault;
}

export async function openVault(file: string, options: OpenOptions = {}): Promise<VaultHandle> {
  const db = await openDb(file, options);
  try {
    migrate(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return { db, file, backend: db.backend };
}
