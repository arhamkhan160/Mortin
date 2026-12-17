import { readFile, stat } from "node:fs/promises";
import {
  candidateRanges,
  symbolExists,
  type LineRange,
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
import {
  diffSinceCommit,
  headCommit,
  hunkIntersects,
  isCommentLine,
  mapOldLine,
  matchesHead,
  type DiffHunk,
} from "./git.ts";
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

export type CheckAction = "unchanged" | "reanchored" | "cosmetic" | "stale" | "retired" | "skipped";

export interface VerifyOutcome {
  id: string;
  previous_status: DrawerStatus;
  status: DrawerStatus;
  action: CheckAction;
  /** Why the action happened; used for aggregate metrics and `why`. */
  reason: string;
  diff_summary: string;
  claim: string;
  fingerprint: string | null;
  line_start: number;
  line_end: number;
}

/** In-memory only; emptied at process start and never persisted (§9.2). */
export interface FileStat {
  mtimeMs: number;
  size: number;
}

export type StatCache = Map<string, FileStat>;

/** Per-pass memo of git answers (diffs, HEAD, clean files): one spawn per question, not per drawer. */
export type DiffCache = Map<string, unknown>;

function once<T>(cache: DiffCache, key: string, ask: () => T): T {
  if (!cache.has(key)) cache.set(key, ask());
  return cache.get(key) as T;
}

function outcome(
  drawer: Drawer,
  action: CheckAction,
  status: DrawerStatus,
  summary: string,
  fingerprint: string | null,
  range?: LineRange,
  reason: string = action,
): VerifyOutcome {
  return {
    id: drawer.id,
    previous_status: drawer.status,
    status,
    action,
    reason,
    diff_summary: summary,
    claim: drawer.claim,
    fingerprint,
    line_start: range?.start ?? drawer.line_start,
    line_end: range?.end ?? drawer.line_end,
  };
}

function rangeFingerprint(lines: readonly string[], drawer: Drawer): string | null {
  if (drawer.line_start < 1 || drawer.line_end < drawer.line_start || drawer.line_end > lines.length) {
    return null;
  }
  return fingerprintRange(lines, drawer.line_start, drawer.line_end);
}

function markStale(
  db: Db,
  drawer: Drawer,
  summary: string,
  fingerprint: string | null,
  reason: string,
  started: number,
): VerifyOutcome {
  try {
    updateMechanical(db, drawer.id, { status: "stale" });
  } catch {
    /* the vault write must not mask the safe direction */
  }
  try {
    recordMetric(db, {
      name: "verify_outcome",
      meta: { id: drawer.id, action: "stale", reason, ms: Date.now() - started },
    });
  } catch {
    /* metrics never break verification */
  }
  return outcome(drawer, "stale", "stale", summary, fingerprint, undefined, reason);
}

function noteCosmetic(
  db: Db,
  root: string,
  drawer: Drawer,
  action: "cosmetic" | "reanchored",
  summary: string,
  fingerprint: string,
  range: LineRange,
  reason: string,
  diffs: DiffCache,
): VerifyOutcome {
  // Line numbers only mean something next to the commit they were read against, so a moved
  // anchor is re-paired with HEAD when the file is HEAD's version.
  // ponytail: an uncommitted file keeps the old commit, so a second edit above the anchor in
  // the same uncommitted session maps it twice and it goes stale (never wrongly verified).
  // Upgrade: store the anchor's own base (a blob id) instead of reusing commit_hash.
  const moved = range.start !== drawer.line_start || range.end !== drawer.line_end;
  const head =
    moved && once(diffs, `clean:${drawer.file}`, () => matchesHead(root, drawer.file))
      ? once(diffs, "head", () => headCommit(root))
      : null;
  updateMechanical(db, drawer.id, {
    line_start: range.start,
    line_end: range.end,
    fingerprint,
    ...(head ? { commit_hash: head } : {}),
  });
  recordMetric(db, {
    name: "verify_outcome",
    meta: {
      id: drawer.id,
      action,
      reason,
      from: `${drawer.line_start}-${drawer.line_end}`,
      to: `${range.start}-${range.end}`,
    },
  });
  return outcome(drawer, action, drawer.status, summary, fingerprint, range, reason);
}

/**
 * Lazy staleness check for one drawer (§9.3, §9.5). Never throws: every
 * failure resolves to `stale`, never to `verified` (D23).
 *
 * `statCache` is the per-plugin-process cache from §9.2. `callStats` is the
 * per-model-call cache (one stat per distinct file). `priorStats` is the
 * snapshot of `statCache` taken when the call started: a drawer may only skip
 * hashing when *that* stat matches, never one written earlier in the same call
 * by a sibling drawer in the same file. All are optional so the CLI and tests
 * can force a re-read.
 */
export async function checkDrawer(
  db: Db,
  root: string,
  drawer: Drawer,
  statCache?: StatCache,
  callStats: Map<string, FileStat | null> = new Map(),
  priorStats?: Map<string, FileStat | null>,
  diffs: DiffCache = new Map(),
): Promise<VerifyOutcome> {
  const result = await checkOnce(db, root, drawer, statCache, callStats, priorStats, diffs);
  // A stale drawer whose anchored bytes are again exactly the recorded ones goes back to
  // `assumed`, never `verified`: only the explicit verify tool promotes (D23).
  if (
    drawer.status === "stale" &&
    (result.reason === "fingerprint_match" || result.reason === "symbol_moved" || result.reason === "symbol_found")
  ) {
    try {
      updateMechanical(db, drawer.id, { status: "assumed" });
      recordMetric(db, { name: "verify_outcome", meta: { id: drawer.id, action: "restored", reason: "bytes_restored" } });
    } catch {
      return result; // the vault write failed: stay stale
    }
    return { ...result, status: "assumed", reason: "bytes_restored" };
  }
  return result;
}

async function checkOnce(
  db: Db,
  root: string,
  drawer: Drawer,
  statCache: StatCache | undefined,
  callStats: Map<string, FileStat | null>,
  priorStats: Map<string, FileStat | null> | undefined,
  diffs: DiffCache,
): Promise<VerifyOutcome> {
  const started = Date.now();
  if (drawer.file === TASK_SENTINEL) {
    return outcome(
      drawer,
      "skipped",
      drawer.status,
      "task-anchored drawer; no file to hash",
      null,
      undefined,
      "task_anchor",
    );
  }

  let absolute: string;
  try {
    absolute = resolveInside(root, drawer.file).absolute;
  } catch (err) {
    return markStale(
      db,
      drawer,
      `file could not be read (${err instanceof Error ? err.message : String(err)})`,
      null,
      "resolve_failed",
      started,
    );
  }

  let fileStat: FileStat | null;
  if (callStats.has(drawer.file)) {
    fileStat = callStats.get(drawer.file) ?? null;
    if (fileStat === null) {
      return markStale(db, drawer, "file could not be read (stat failed)", null, "stat_failed", started);
    }
  } else {
    try {
      const st = await stat(absolute);
      fileStat = { mtimeMs: st.mtimeMs, size: st.size };
    } catch (err) {
      callStats.set(drawer.file, null);
      return markStale(
        db,
        drawer,
        `file could not be read (${err instanceof Error ? err.message : String(err)})`,
        null,
        "stat_failed",
        started,
      );
    }
    callStats.set(drawer.file, fileStat);
  }

  const cached = priorStats ? priorStats.get(drawer.file) : statCache?.get(drawer.file);
  if (
    cached &&
    cached.mtimeMs === fileStat.mtimeMs &&
    cached.size === fileStat.size &&
    (drawer.status === "verified" || drawer.status === "assumed")
  ) {
    // Zero reads: the file has not changed since the last successful check.
    // No metric row here: the aggregate is recorded once per injection so a
    // warm cache stays under the §9.3 budget.
    return outcome(
      drawer,
      "unchanged",
      drawer.status,
      "file stat unchanged since last check",
      drawer.fingerprint,
      undefined,
      "stat_unchanged",
    );
  }

  let lines: string[];
  try {
    lines = await readFileLines(absolute);
  } catch (err) {
    return markStale(
      db,
      drawer,
      `file could not be read (${err instanceof Error ? err.message : String(err)})`,
      null,
      "read_failed",
      started,
    );
  }

  // Cache only after a successful read, never before (§9.3).
  statCache?.set(drawer.file, fileStat);

  if (drawer.kind === "exists" && drawer.symbol) return checkExists(db, drawer, lines, started);

  try {
    const width = drawer.line_end - drawer.line_start + 1;
    const current = rangeFingerprint(lines, drawer);
    if (current !== null && current === drawer.fingerprint) {
      return outcome(
        drawer,
        "unchanged",
        drawer.status,
        "anchored code matches the recorded fingerprint",
        current,
        undefined,
        "fingerprint_match",
      );
    }
    return classify(db, root, drawer, lines, width, current, started, diffs);
  } catch (err) {
    // Any exception in this path resolves to stale. D23 is not a style choice.
    return markStale(
      db,
      drawer,
      `verification failed (${err instanceof Error ? err.message : String(err)})`,
      null,
      "classify_failed",
      started,
    );
  }
}

/**
 * An `exists` drawer is true exactly while its symbol is defined in the file, so the
 * lookup is the check: the anchor follows the definition line, and a missing symbol is stale.
 * The caller's restore rule still brings a stale one back only as `assumed`.
 */
function checkExists(db: Db, drawer: Drawer, lines: readonly string[], started: number): VerifyOutcome {
  const range = candidateRanges(lines, drawer.symbol!, 1)[0];
  if (!range) {
    return markStale(db, drawer, `symbol ${drawer.symbol} is no longer defined here`, null, "symbol_missing", started);
  }
  const fp = fingerprintRange(lines, range.start, range.end);
  if (range.start !== drawer.line_start || fp !== drawer.fingerprint) {
    updateMechanical(db, drawer.id, { line_start: range.start, line_end: range.end, fingerprint: fp });
  }
  return outcome(drawer, "unchanged", drawer.status, `symbol ${drawer.symbol} is defined`, fp, range, "symbol_found");
}

/**
 * §9.5 classification after a hash mismatch. Cosmetic changes update the
 * fingerprint and keep the status; a moved symbol with an unchanged body
 * re-anchors; everything else resolves to stale or retired. This path never
 * promotes a drawer to `verified`.
 */
function classify(
  db: Db,
  root: string,
  drawer: Drawer,
  lines: readonly string[],
  width: number,
  currentFingerprint: string | null,
  started: number,
  diffs: DiffCache,
): VerifyOutcome {
  if (!drawer.commit_hash) {
    return markStale(db, drawer, "no commit to diff against", currentFingerprint, "no_commit", started);
  }

  const commit = drawer.commit_hash;
  const hunks = once(diffs, `diff:${commit}:${drawer.file}`, () => diffSinceCommit(root, commit, drawer.file));
  if (hunks === null) {
    return markStale(db, drawer, "git diff unavailable for this file", currentFingerprint, "git_diff_failed", started);
  }

  if (hunks.length === 0) {
    // The file is its commit's version, yet the anchor's bytes differ: the pair is not trustworthy.
    return markStale(db, drawer, "anchor does not match its own commit", currentFingerprint, "commit_mismatch", started);
  }

  const intersecting = hunks.filter((h) => hunkIntersects(h, drawer.line_start, drawer.line_end));
  if (intersecting.length === 0) {
    const mapped = mapAnchor(hunks, drawer, lines.length);
    if (!mapped) {
      return markStale(db, drawer, "anchor could not be mapped through the diff", null, "map_failed", started);
    }
    const fp = fingerprintRange(lines, mapped.start, mapped.end);
    if (fp !== drawer.fingerprint) {
      return markStale(
        db,
        drawer,
        "anchored bytes changed outside the git hunks",
        fp,
        "outside_anchor_mismatch",
        started,
      );
    }
    return noteCosmetic(
      db,
      root,
      drawer,
      "cosmetic",
      "changed outside anchor; anchor moved, fingerprint updated",
      fp,
      mapped,
      "changed outside anchor",
      diffs,
    );
  }

  if (onlyCosmetic(intersecting)) {
    const mapped = mapAnchor(hunks, drawer, lines.length);
    if (!mapped) {
      return markStale(db, drawer, "cosmetic change moved the anchor out of range", null, "map_failed", started);
    }
    const fp = fingerprintRange(lines, mapped.start, mapped.end);
    return noteCosmetic(
      db,
      root,
      drawer,
      "cosmetic",
      "comment or whitespace change; fingerprint updated",
      fp,
      mapped,
      "comment-or-whitespace",
      diffs,
    );
  }

  // §9.5: the symbol is a hint for re-anchoring only, never trusted for truth.
  if (drawer.symbol) {
    for (const range of candidateRanges(lines, drawer.symbol, width)) {
      const candidate = fingerprintRange(lines, range.start, range.end);
      if (candidate === drawer.fingerprint) {
        return noteCosmetic(
          db,
          root,
          drawer,
          "reanchored",
          `symbol moved to lines ${range.start}-${range.end}; body unchanged`,
          candidate,
          range,
          "symbol_moved",
          diffs,
        );
      }
    }
    if (!symbolExists(lines, drawer.symbol)) {
      updateMechanical(db, drawer.id, { status: "retired" });
      recordMetric(db, {
        name: "verify_outcome",
        meta: { id: drawer.id, action: "retired", reason: "symbol_deleted", ms: Date.now() - started },
      });
      return outcome(drawer, "retired", "retired", `symbol ${drawer.symbol} no longer exists`, currentFingerprint);
    }
  }

  return markStale(db, drawer, "anchor text changed", currentFingerprint, "anchor_changed", started);
}

/** The hunks change only comments, blank lines and whitespace: the code tokens read the same. */
function onlyCosmetic(hunks: readonly DiffHunk[]): boolean {
  const code = (side: readonly string[]): string =>
    side.filter((l) => l.trim().length > 0 && !isCommentLine(l)).map((l) => l.replace(/\s+/g, "")).join("\n");
  return code(hunks.flatMap((h) => h.removed)) === code(hunks.flatMap((h) => h.added));
}

function mapAnchor(
  hunks: readonly DiffHunk[],
  drawer: Drawer,
  fileLines: number,
): LineRange | null {
  const start = mapOldLine(hunks, drawer.line_start);
  const end = mapOldLine(hunks, drawer.line_end);
  if (start < 1 || end < start || end > fileLines) return null;
  return { start, end };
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
  // Explicit verification never trusts the stat cache: it re-reads the code.
  const result = await checkDrawer(db, root, drawer);

  let status = result.status;
  let summary = result.diff_summary;
  if (result.action === "unchanged" && (drawer.status === "stale" || drawer.status === "suspect")) {
    status = "verified";
    summary = "re-derived: anchored code matches the recorded fingerprint";
  } else if (result.action === "unchanged" && drawer.status === "assumed") {
    summary = "anchored code matches, but the claim is still assumed; reason with the code before marking it verified";
  }

  if (status !== drawer.status && status !== result.status) {
    // Defensive: keep the row and the outcome in sync.
    updateMechanical(db, drawer.id, { status });
  }
  if (drawer.source === "model") {
    const fresh = getDrawer(db, id) ?? drawer;
    const v = appendVersion(db, fresh, note ?? summary);
    return {
      id,
      previous_status: drawer.status,
      new_status: status,
      diff_summary: summary,
      claim: drawer.claim,
      version: v.version,
    };
  }
  return {
    id,
    previous_status: drawer.status,
    new_status: status,
    diff_summary: summary,
    claim: drawer.claim,
    version: null,
  };
}
