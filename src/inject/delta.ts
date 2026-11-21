import type { Db } from "../core/db.ts";
import { getDrawer, type Drawer } from "../core/drawers.ts";
import { drawerLine } from "./render.ts";

/**
 * Multi-host §7.1. Hooks add context to history instead of rewriting the
 * system prompt, so after one full chest each turn injects only what changed.
 * The `injected` ledger records what the host session has already been shown.
 */
interface LedgerRow {
  drawer_id: string;
  fingerprint: string;
  status: string;
}

const INVALID = new Set(["stale", "suspect", "retired"]);

function ledger(db: Db, sessionId: string): Map<string, LedgerRow> {
  const rows = db.all<LedgerRow>(
    "SELECT drawer_id, fingerprint, status FROM injected WHERE session_id = ?",
    sessionId,
  );
  return new Map(rows.map((r) => [r.drawer_id, r]));
}

function mark(db: Db, sessionId: string, id: string, fingerprint: string, status: string): void {
  db.run(
    `INSERT INTO injected (session_id, drawer_id, fingerprint, status, at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(session_id, drawer_id) DO UPDATE SET fingerprint = excluded.fingerprint,
       status = excluded.status, at = excluded.at`,
    sessionId,
    id,
    fingerprint,
    status,
    Date.now(),
  );
}

/** A full chest replaces whatever the host saw before (startup, resume, compact). */
export function recordFullChest(db: Db, sessionId: string, included: readonly Drawer[]): void {
  db.tx(() => {
    db.run("DELETE FROM injected WHERE session_id = ?", sessionId);
    for (const d of included) mark(db, sessionId, d.id, d.fingerprint, d.status);
  });
}

export interface ChestDelta {
  changed: Drawer[];
  /** Drawers the host was shown that are now stale, suspect, retired or gone. */
  invalid: { id: string; status: string }[];
  text: string | null;
}

/**
 * `included` is the current full selection (already verified). The delta is
 * new or changed drawers plus previously shown drawers that stopped being
 * valid. Drawers merely dropped by the budget stay valid in history and are
 * not repeated.
 */
export function chestDelta(db: Db, sessionId: string, included: readonly Drawer[]): ChestDelta {
  const seen = ledger(db, sessionId);
  const changed = included.filter((d) => {
    const prior = seen.get(d.id);
    return !prior || prior.fingerprint !== d.fingerprint || prior.status !== d.status;
  });
  const includedIds = new Set(included.map((d) => d.id));
  const invalid: { id: string; status: string }[] = [];
  for (const prior of seen.values()) {
    if (includedIds.has(prior.drawer_id)) continue;
    const now = getDrawer(db, prior.drawer_id);
    const status = now ? now.status : "retired";
    if (INVALID.has(status) && status !== prior.status) invalid.push({ id: prior.drawer_id, status });
  }

  db.tx(() => {
    for (const d of changed) mark(db, sessionId, d.id, d.fingerprint, d.status);
    for (const v of invalid) {
      const prior = seen.get(v.id)!;
      mark(db, sessionId, v.id, prior.fingerprint, v.status);
    }
  });

  if (changed.length === 0 && invalid.length === 0) return { changed, invalid, text: null };
  const lines = ["<chest-delta>"];
  const section = (title: string, rows: readonly Drawer[]): void => {
    if (rows.length === 0) return;
    lines.push(title);
    for (const d of rows) lines.push(drawerLine(d));
  };
  section("verified (new or changed):", changed.filter((d) => d.status === "verified" && d.kind !== "dead_end"));
  section(
    "assumed (needs verification):",
    changed.filter((d) => d.status === "assumed" && d.kind !== "dead_end"),
  );
  section("dead ends (do not retry):", changed.filter((d) => d.kind === "dead_end"));
  if (invalid.length > 0) {
    lines.push("no longer valid (call verify before trusting):");
    for (const v of invalid) lines.push(`- [${v.id}] ${v.status}`);
  }
  lines.push("</chest-delta>");
  return { changed, invalid, text: lines.join("\n") };
}
