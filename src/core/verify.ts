import { readFile } from "node:fs/promises";
import {
  candidateRanges,
  symbolExists,
} from "./anchor.ts";
import {
  appendVersion,
  getDrawer,
  TASK_SENTINEL,
  updateMechanical,
  type Drawer,
  type DrawerStatus,
} from "./drawers.ts";
import { assertRange, fingerprintRange, splitLines } from "./fingerprint.ts";
import { isBinary, resolveInside } from "./paths.ts";
import { recordMetric } from "../meter/record.ts";
import type { Db } from "./db.ts";

export async function readTextFile(absolute: string, retry = true): Promise<string> {
  try {
    const buf = await readFile(absolute);
    if (isBinary(buf)) throw new Error("file is binary");
    return buf.toString("utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    const transient = code === "EBUSY" || code === "EPERM" || code === "EACCES";
    if (retry && transient) {
      // §28.1: retry once after 20 ms, then resolve to stale. Never block.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return readTextFile(absolute, false);
    }
    throw err;
  }
}

export async function readFileLines(absolute: string): Promise<string[]> {
  return splitLines(await readTextFile(absolute));
}

export interface ResolvedRange {
  lines: string[];
  file_lines: number;
  fingerprint: string;
}

/** Read exactly the anchored lines. Throws on missing/binary/out-of-range. */
export async function readRange(
  root: string,
  file: string,
  start: number,
  end: number,
): Promise<ResolvedRange> {
  const { absolute } = resolveInside(root, file);
  const all = await readFileLines(absolute);
  assertRange(start, end, all.length);
  const lines = all.slice(start - 1, end);
  return { lines, file_lines: all.length, fingerprint: fingerprintRange(all, start, end) };
}

export type CheckAction = "unchanged" | "reanchored" | "stale" | "retired" | "skipped";

export interface VerifyOutcome {
  id: string;
  previous_status: DrawerStatus;
  status: DrawerStatus;
  action: CheckAction;
  diff_summary: string;
  claim: string;
  fingerprint: string | null;
  line_start: number;
  line_end: number;
}

function outcome(
  drawer: Drawer,
  action: CheckAction,
  status: DrawerStatus,
  summary: string,
  fingerprint: string | null,
): VerifyOutcome {
  return {
    id: drawer.id,
    previous_status: drawer.status,
    status,
    action,
    diff_summary: summary,
    claim: drawer.claim,
    fingerprint,
    line_start: drawer.line_start,
    line_end: drawer.line_end,
  };
}

/**
 * Lazy staleness check for one drawer (§9.3, §9.5). Never throws: every
 * failure resolves to `stale`, never to `verified` (D23).
 */
export async function checkDrawer(db: Db, root: string, drawer: Drawer): Promise<VerifyOutcome> {
  const started = Date.now();
  if (drawer.file === TASK_SENTINEL) {
    return outcome(drawer, "skipped", drawer.status, "task-anchored drawer; no file to hash", null);
  }

  let lines: string[];
  let currentFingerprint: string | null = null;
  try {
    const { absolute } = resolveInside(root, drawer.file);
    lines = await readFileLines(absolute);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const summary = `file could not be read (${reason})`;
    updateMechanical(db, drawer.id, { status: "stale" });
    recordMetric(db, {
      name: "verify_outcome",
      meta: { id: drawer.id, action: "stale", reason: "read_failed" },
    });
    return outcome(drawer, "stale", "stale", summary, null);
  }

  try {
    const width = drawer.line_end - drawer.line_start + 1;
    if (
      drawer.line_start >= 1 &&
      drawer.line_end >= drawer.line_start &&
      drawer.line_end <= lines.length
    ) {
      currentFingerprint = fingerprintRange(lines, drawer.line_start, drawer.line_end);
      if (currentFingerprint === drawer.fingerprint) {
        return outcome(
          drawer,
          "unchanged",
          drawer.status,
          "anchored code matches the recorded fingerprint",
          currentFingerprint,
        );
      }
    }

    // Changed: try to re-anchor the same symbol somewhere else in the file.
    if (drawer.symbol) {
      for (const range of candidateRanges(lines, drawer.symbol, width)) {
        const candidate = fingerprintRange(lines, range.start, range.end);
        if (candidate === drawer.fingerprint) {
          updateMechanical(db, drawer.id, {
            line_start: range.start,
            line_end: range.end,
            fingerprint: candidate,
          });
          recordMetric(db, {
            name: "verify_outcome",
            meta: { id: drawer.id, action: "reanchored", from: `${drawer.line_start}-${drawer.line_end}`, to: `${range.start}-${range.end}` },
          });
          return {
            ...outcome(
              drawer,
              "reanchored",
              drawer.status,
              `symbol moved to lines ${range.start}-${range.end}; body unchanged`,
              candidate,
            ),
            line_start: range.start,
            line_end: range.end,
          };
        }
      }
      if (!symbolExists(lines, drawer.symbol)) {
        updateMechanical(db, drawer.id, { status: "retired" });
        recordMetric(db, {
          name: "verify_outcome",
          meta: { id: drawer.id, action: "retired", reason: "symbol_deleted" },
        });
        return outcome(drawer, "retired", "retired", `symbol ${drawer.symbol} no longer exists`, currentFingerprint);
      }
    }

    updateMechanical(db, drawer.id, { status: "stale" });
    recordMetric(db, {
      name: "verify_outcome",
      meta: { id: drawer.id, action: "stale", ms: Date.now() - started },
    });
    return outcome(drawer, "stale", "stale", "anchor text changed", currentFingerprint);
  } catch (err) {
    // Any exception in this path resolves to stale. D23 is not a style choice.
    const reason = err instanceof Error ? err.message : String(err);
    try {
      updateMechanical(db, drawer.id, { status: "stale" });
    } catch {
      /* the vault write must not mask the safe direction */
    }
    return outcome(drawer, "stale", "stale", `verification failed (${reason})`, currentFingerprint);
  }
}

export interface VerifyOnDemandResult {
  id: string;
  previous_status: DrawerStatus;
  new_status: DrawerStatus;
  diff_summary: string;
  claim: string;
  version: number | null;
}

/**
 * Explicit re-derivation (§9.4, §12.3). Only ever called from the `verify`
 * tool, never in the background. Auto drawers update in place.
 */
export async function verifyOnDemand(
  db: Db,
  root: string,
  id: string,
  note?: string,
): Promise<VerifyOnDemandResult> {
  const drawer = getDrawer(db, id);
  if (!drawer) throw new Error(`no drawer with id ${id}`);
  const result = await checkDrawer(db, root, drawer);

  let status = result.status;
  let summary = result.diff_summary;
  if (result.action === "unchanged" && (drawer.status === "stale" || drawer.status === "suspect")) {
    status = "verified";
    summary = "re-derived: anchored code matches the recorded fingerprint";
  } else if (result.action === "unchanged" && drawer.status === "assumed") {
    summary = "anchored code matches, but the claim is still assumed; reason with the code before marking it verified";
  }

  let version: number | null = null;
  if (status !== drawer.status && status !== result.status) {
    // Defensive: keep the row and the outcome in sync.
    updateMechanical(db, drawer.id, { status });
  }
  if (drawer.source === "model") {
    const fresh = getDrawer(db, id) ?? drawer;
    const v = appendVersion(db, fresh, note ?? summary);
    version = v.version;
  }
  return {
    id,
    previous_status: drawer.status,
    new_status: status,
    diff_summary: summary,
    claim: drawer.claim,
    version,
  };
}
