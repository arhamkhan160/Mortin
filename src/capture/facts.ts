import { fingerprintLines } from "../core/fingerprint.ts";
import { headCommit } from "../core/git.ts";
import { insertDrawer, updateMechanical, type Drawer } from "../core/drawers.ts";
import type { Db } from "../core/db.ts";
import { recordMetric } from "../meter/record.ts";
import { countAutoDrawers } from "./access.ts";
import { extractStructuralFacts } from "./structural.ts";
import { AUTO_DRAWER_LIMIT } from "./edits.ts";

export interface FactDeps {
  db: Db;
  root: string;
  maxFactsPerFile: number;
  task_id: string | null;
  session_id: string | null;
}

export interface FactCaptureResult {
  facts: Drawer[];
  firstSymbol: string | null;
}

/**
 * Structural facts (§12.0 capture point 2). At most `maxFactsPerFile` per file
 * per task, deduplicated by (file, symbol). A re-read of a known definition
 * refreshes its fingerprint instead of inserting a second drawer.
 */
export function recordStructuralFacts(
  deps: FactDeps,
  file: string,
  lines: readonly string[],
  offset: number,
): FactCaptureResult {
  if (deps.maxFactsPerFile <= 0 || lines.length === 0) {
    return { facts: [], firstSymbol: null };
  }

  const existingRows = deps.db.all<Drawer>(
    "SELECT * FROM drawer WHERE task_id IS ? AND source = 'auto' AND kind = 'fact' AND file = ? AND symbol IS NOT NULL ORDER BY id ASC",
    deps.task_id,
    file,
  );
  const existing = new Map(existingRows.map((d) => [d.symbol as string, d]));
  let total = existingRows.length;
  let autoCount = countAutoDrawers(deps.db, deps.task_id);
  let firstSymbol: string | null = null;
  const facts: Drawer[] = [];

  const candidates = extractStructuralFacts({
    file,
    lines,
    offset,
    maxFacts: deps.maxFactsPerFile,
  });

  for (const candidate of candidates) {
    firstSymbol ??= candidate.symbol;
    const line = candidate.line_start;
    const fingerprint = fingerprintLines([lines[line - offset] ?? ""]);
    const prior = existing.get(candidate.symbol);
    if (prior) {
      const changed =
        prior.claim !== candidate.claim ||
        prior.line_start !== line ||
        prior.line_end !== line ||
        prior.fingerprint !== fingerprint ||
        prior.status !== "verified";
      if (changed) {
        updateMechanical(deps.db, prior.id, {
          claim: candidate.claim,
          line_start: line,
          line_end: line,
          fingerprint,
          status: "verified",
        });
        facts.push({
          ...prior,
          claim: candidate.claim,
          line_start: line,
          line_end: line,
          fingerprint,
          status: "verified",
        });
      }
      continue;
    }

    if (total >= deps.maxFactsPerFile) continue;
    if (autoCount >= AUTO_DRAWER_LIMIT) {
      recordMetric(deps.db, {
        name: "auto_fact_overflow",
        meta: { file, task_id: deps.task_id },
        task_id: deps.task_id,
        session_id: deps.session_id,
      });
      continue;
    }
    const drawer = insertDrawer(deps.db, {
      task_id: deps.task_id,
      kind: "fact",
      claim: candidate.claim,
      file,
      symbol: candidate.symbol,
      line_start: line,
      line_end: line,
      fingerprint,
      commit_hash: headCommit(deps.root),
      status: "verified",
      source: "auto",
    });
    facts.push(drawer);
    existing.set(candidate.symbol, drawer);
    total++;
    autoCount++;
  }

  if (firstSymbol === null) {
    // A filtered read may contain no definition; still expose the first one for
    // the access trace so symbol-based selection has something to match.
    firstSymbol = candidates[0]?.symbol ?? null;
  }
  return { facts, firstSymbol };
}
