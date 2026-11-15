import { fingerprintLines } from "../core/fingerprint.ts";
import { headCommit } from "../core/git.ts";
import { insertDrawer, updateMechanical, type Drawer } from "../core/drawers.ts";
import { resolveInside, toVaultPath } from "../core/paths.ts";
import { readFileLines } from "../core/verify.ts";
import type { Db } from "../core/db.ts";
import type { MortinConfig } from "../plugin/config.ts";
import { countAutoDrawers, type AccessRow } from "../capture/access.ts";
import { AUTO_DRAWER_LIMIT } from "../capture/edits.ts";
import { recordMetric } from "../meter/record.ts";

/**
 * A sweep fact is the collapsed access line for one file (§12.0). The claim
 * shape is the marker (the schema has no extra column for capture origin), so
 * edit anchors and structural facts are never mistaken for it.
 */
export const SWEEP_CLAIM_RE = / was read \d+ times and edited \d+ times in this task$/;

export function isSweepClaim(claim: string): boolean {
  return SWEEP_CLAIM_RE.test(claim);
}

export interface SweepDeps {
  db: Db;
  root: string;
  config: MortinConfig;
  task_id: string | null;
  session_id: string | null;
}

export interface SweepResult {
  rows: number;
  files: number;
  created: number;
  updated: number;
  skipped: number;
}

interface AccessCounts {
  reads: number;
  edits: number;
}

function countsFor(db: Db, taskId: string | null, file: string): AccessCounts {
  const rows = db.all<{ action: string; n: number }>(
    "SELECT action, COUNT(*) AS n FROM access WHERE task_id IS ? AND path = ? GROUP BY action",
    taskId,
    file,
  );
  let reads = 0;
  let edits = 0;
  for (const row of rows) {
    if (row.action === "edit") edits += Number(row.n);
    else reads += Number(row.n);
  }
  return { reads, edits };
}

function collapsedFor(db: Db, taskId: string | null, file: string): Drawer | null {
  const rows = db.all<Drawer>(
    "SELECT * FROM drawer WHERE task_id IS ? AND source = 'auto' AND kind = 'fact' AND file = ? AND symbol IS NULL ORDER BY id ASC",
    taskId,
    file,
  );
  return rows.find((row) => isSweepClaim(row.claim)) ?? null;
}

/**
 * Fold unswept access rows into one collapsed auto fact per file and mark the
 * rows swept (§11, §12.0). Counts are cumulative for the task, so a second
 * compaction updates the same drawer instead of adding a duplicate. Failure to
 * read a file never blocks the sweep: the access trace is still marked swept.
 */
export async function sweepAccess(deps: SweepDeps): Promise<SweepResult> {
  const unswept = deps.db.all<AccessRow>(
    "SELECT * FROM access WHERE task_id IS ? AND swept = 0 ORDER BY id ASC",
    deps.task_id,
  );
  if (unswept.length === 0) return { rows: 0, files: 0, created: 0, updated: 0, skipped: 0 };

  const files = [...new Set(unswept.map((row) => toVaultPath(row.path)))].sort();
  const result: SweepResult = { rows: unswept.length, files: files.length, created: 0, updated: 0, skipped: 0 };
  let autoCount = countAutoDrawers(deps.db, deps.task_id);

  for (const file of files) {
    const counts = countsFor(deps.db, deps.task_id, file);
    const claim = `${file} was read ${counts.reads} times and edited ${counts.edits} times in this task`;

    let lines: string[] = [];
    try {
      const { absolute } = resolveInside(deps.root, file);
      lines = await readFileLines(absolute);
    } catch {
      /* a deleted or unreadable file still gets its access row folded */
    }
    const fingerprint = fingerprintLines(lines.length > 0 ? [lines[0]!] : []);

    const existing = collapsedFor(deps.db, deps.task_id, file);
    if (existing) {
      updateMechanical(deps.db, existing.id, {
        claim,
        line_start: 1,
        line_end: 1,
        fingerprint,
        status: "verified",
      });
      result.updated++;
      continue;
    }

    if (autoCount >= AUTO_DRAWER_LIMIT) {
      recordMetric(deps.db, {
        name: "auto_fact_overflow",
        meta: { file, reason: "sweep", task_id: deps.task_id },
        task_id: deps.task_id,
        session_id: deps.session_id,
      });
      result.skipped++;
      continue;
    }

    insertDrawer(deps.db, {
      task_id: deps.task_id,
      kind: "fact",
      claim,
      file,
      symbol: null,
      line_start: 1,
      line_end: 1,
      fingerprint,
      commit_hash: headCommit(deps.root),
      status: "verified",
      source: "auto",
    });
    autoCount++;
    result.created++;
  }

  deps.db.run("UPDATE access SET swept = 1 WHERE task_id IS ? AND swept = 0", deps.task_id);
  return result;
}
