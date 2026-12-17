import type { Db } from "../core/db.ts";
import { getTask, type Task } from "../core/tasks.ts";
import type { Drawer } from "../core/drawers.ts";
import { alreadyReadFiles, unsweptCounts, type AccessRow } from "../capture/access.ts";
import { recordMetric } from "../meter/record.ts";
import type { MortinConfig } from "../plugin/config.ts";
import { rankDrawers, turnFiles, turnSymbols, type RankContext } from "./rank.ts";
import { tokenEstimate } from "./budget.ts";
import { readBlockLines, renderChest, sanitize, untrustedText } from "./render.ts";
import type { VerifyOutcome } from "../core/verify.ts";

export interface BuildInjectionInput {
  db: Db;
  config: MortinConfig;
  taskId: string;
  sessionId: string | null;
  turnAccesses: readonly AccessRow[];
  /** Drawer ids already present verbatim in the system parts. */
  excludeIds?: ReadonlySet<string>;
  /** §9.3 verification seam. M3 wires the stat-cache implementation here. */
  verify?: (drawer: Drawer) => Promise<CheckedDrawer>;
}

export interface CheckedDrawer {
  /** The drawer as it exists after verification, or null if it vanished. */
  drawer: Drawer | null;
  outcome: VerifyOutcome;
}

export interface InjectionResult {
  text: string | null;
  tokens: number;
  included: Drawer[];
  dropped: number;
  autoFacts: number;
  stale: number;
  verifyTruncated: number;
}

function addRows(target: Map<string, Drawer>, rows: readonly Drawer[]): void {
  for (const row of rows) {
    if (row.status === "retired") continue;
    target.set(row.id, row);
  }
}

function currentTaskDrawers(db: Db, taskId: string): Drawer[] {
  return db.all<Drawer>(
    "SELECT * FROM drawer WHERE task_id = ? AND status <> 'retired' ORDER BY id ASC",
    taskId,
  );
}

function repoDrawersForFiles(db: Db, files: readonly string[]): Drawer[] {
  const out: Drawer[] = [];
  for (const file of files) {
    out.push(
      ...db.all<Drawer>(
        "SELECT * FROM drawer WHERE task_id IS NULL AND file = ? AND status <> 'retired' ORDER BY id ASC",
        file,
      ),
    );
  }
  return out;
}

function repoDrawersForSymbols(db: Db, symbols: readonly string[]): Drawer[] {
  const out: Drawer[] = [];
  for (const symbol of symbols) {
    out.push(
      ...db.all<Drawer>(
        "SELECT * FROM drawer WHERE task_id IS NULL AND symbol = ? AND status <> 'retired' ORDER BY id ASC",
        symbol,
      ),
    );
  }
  return out;
}

function gotchasForFiles(db: Db, taskId: string, files: readonly string[]): Drawer[] {
  if (files.length === 0) return [];
  const placeholders = files.map(() => "?").join(", ");
  return db.all<Drawer>(
    `SELECT * FROM drawer
      WHERE kind = 'gotcha' AND status <> 'retired' AND file IN (${placeholders})
        AND (task_id = ? OR task_id IS NULL)
      ORDER BY id ASC`,
    ...files,
    taskId,
  );
}

function recentDeadEnds(db: Db, taskId: string): Drawer[] {
  return db.all<Drawer>(
    `SELECT * FROM drawer
      WHERE kind = 'dead_end' AND status IN ('verified', 'assumed')
        AND (task_id = ? OR task_id IS NULL)
      ORDER BY created_at DESC, id DESC LIMIT 3`,
    taskId,
  );
}

function headerHypothesis(
  task: Task | null,
  candidates: ReadonlyMap<string, Drawer>,
): { text: string; status: string; drawerId: string | null } | null {
  const stored = task?.hypothesis;
  if (stored !== null && stored !== undefined && stored.trim().length > 0) {
    return { text: untrustedText(stored), status: "assumed", drawerId: null };
  }
  const hypotheses = [...candidates.values()]
    .filter((d) => d.kind === "hypothesis" && (d.status === "verified" || d.status === "assumed"))
    .sort((a, b) => (b.updated_at !== a.updated_at ? b.updated_at - a.updated_at : a.id < b.id ? -1 : 1));
  const chosen = hypotheses[0];
  if (!chosen) return null;
  return { text: untrustedText(chosen.claim), status: chosen.status, drawerId: chosen.id };
}

/**
 * Builds the single `<chest>` block (§10). Selection, verification, ranking,
 * budget and metrics happen here so the hook stays wiring only.
 */
export async function buildInjection(input: BuildInjectionInput): Promise<InjectionResult> {
  const { db, config, taskId, sessionId, excludeIds } = input;
  const task = getTask(db, taskId);
  const turnPaths = input.turnAccesses.map((a) => a.path);
  const files = turnFiles(turnPaths, config.recentAccessWindow);
  const symbols = turnSymbols(
    input.turnAccesses.map((a) => a.symbol),
    config.recentAccessWindow,
  );
  const rankContext: RankContext = { files, symbols };

  const candidates = new Map<string, Drawer>();
  addRows(candidates, currentTaskDrawers(db, taskId));
  addRows(candidates, repoDrawersForFiles(db, [...files]));
  addRows(candidates, repoDrawersForSymbols(db, [...symbols]));
  addRows(candidates, gotchasForFiles(db, taskId, [...files]));
  addRows(candidates, recentDeadEnds(db, taskId));
  for (const id of excludeIds ?? []) candidates.delete(id);

  // At most `maxFactsPerFile` auto structural facts per touched file (§10.1).
  const autoPerFile = new Map<string, number>();
  for (const [id, drawer] of candidates) {
    if (drawer.source !== "auto" || drawer.kind !== "fact" || drawer.symbol === null) continue;
    const n = autoPerFile.get(drawer.file) ?? 0;
    if (n >= config.maxFactsPerFile) {
      candidates.delete(id);
      continue;
    }
    autoPerFile.set(drawer.file, n + 1);
  }

  const hypothesis = headerHypothesis(task, candidates);
  if (hypothesis?.drawerId) candidates.delete(hypothesis.drawerId);

  // Verification happens in initial rank order, capped, and never more (§9.3).
  let verifyTruncated = 0;
  let verifyMs = 0;
  if (input.verify) {
    const initial = rankDrawers([...candidates.values()], rankContext);
    const cap = Math.max(0, config.verifyCandidatesMax);
    const toVerify = initial.slice(0, cap);
    verifyTruncated = Math.max(0, initial.length - toVerify.length);
    const started = Date.now();
    let statSkipped = 0;
    for (const drawer of toVerify) {
      try {
        const checked = await input.verify(drawer);
        if (checked.drawer) candidates.set(checked.drawer.id, checked.drawer);
        if (checked.outcome.reason === "stat_unchanged") statSkipped++;
      } catch {
        // §9.3/D23: a failed verification is stale, never verified.
        candidates.set(drawer.id, { ...drawer, status: "stale" });
      }
    }
    verifyMs = Date.now() - started;
    recordMetric(db, {
      name: "verify_candidates",
      value: toVerify.length,
      meta: { truncated: verifyTruncated, files: new Set(toVerify.map((d) => d.file)).size },
      task_id: taskId,
      session_id: sessionId,
    });
    if (statSkipped > 0) {
      // One aggregate row instead of one per drawer keeps the warm path cheap.
      recordMetric(db, {
        name: "verify_stat_skipped",
        value: statSkipped,
        task_id: taskId,
        session_id: sessionId,
      });
    }
    recordMetric(db, {
      name: "verify_ms",
      value: verifyMs,
      task_id: taskId,
      session_id: sessionId,
    });
    if (verifyTruncated > 0) {
      recordMetric(db, {
        name: "verify_truncated",
        value: verifyTruncated,
        task_id: taskId,
        session_id: sessionId,
      });
    }
  }

  const stale = [...candidates.values()].filter(
    (d) => d.status === "stale" || d.status === "suspect",
  ).length;

  const ranked = rankDrawers(
    [...candidates.values()].filter(
      (d) => (d.status === "verified" || d.status === "assumed") && d.kind !== "dead_end",
    ),
    rankContext,
  );
  const allDeadEnds = recentDeadEnds(db, taskId);

  // Auto facts have their own cap and are the first thing dropped (§10.2).
  let autoTokens = 0;
  const autoCap = config.autoFactBudget;
  const autoSelected = new Set<string>();
  const ignoredAuto = new Set<string>();
  for (const drawer of ranked) {
    if (drawer.source !== "auto") continue;
    const cost = tokenEstimate(`- [${drawer.id}] ${drawer.claim} (${drawer.file}:${drawer.line_start}-${drawer.line_end})`);
    if (autoTokens + cost > autoCap) {
      ignoredAuto.add(drawer.id);
      continue;
    }
    autoTokens += cost;
    autoSelected.add(drawer.id);
  }

  let modelSelection = ranked.filter((d) => d.source === "model");
  let autoSelection = ranked.filter((d) => d.source === "auto" && autoSelected.has(d.id));
  let deadSelection = [...allDeadEnds];
  let readFiles = alreadyReadFiles(db, taskId);
  let readLines = readBlockLines(readFiles, unsweptCounts(db, taskId)).lines;
  let showStale = stale > 0;

  const header: string[] = [];
  if (task) header.push(`task: ${sanitize(task.title)}`);
  if (hypothesis) header.push(`hypothesis (${hypothesis.status}): ${hypothesis.text}`);
  if (task?.next_step && task.next_step.trim().length > 0) {
    header.push(`next: ${sanitize(task.next_step)}`);
  }

  const compose = (): string => {
    const selected = new Set<string>([...modelSelection, ...autoSelection].map((d) => d.id));
    const chosen = ranked.filter((d) => selected.has(d.id));
    return renderChest({
      header,
      verified: chosen.filter((d) => d.status === "verified"),
      assumed: chosen.filter((d) => d.status === "assumed"),
      readLines,
      deadEnds: deadSelection,
      staleCount: showStale ? stale : 0,
    });
  };

  let text = compose();
  while (tokenEstimate(text) > config.budgetTokens) {
    if (autoSelection.length > 0) {
      autoSelection = autoSelection.slice(0, -1);
    } else if (modelSelection.length > 0) {
      modelSelection = modelSelection.slice(0, -1);
    } else if (readFiles.length > 0) {
      readFiles = readFiles.slice(0, -1);
      readLines = readBlockLines(readFiles, unsweptCounts(db, taskId)).lines;
    } else if (showStale) {
      showStale = false;
    } else if (deadSelection.length > 0) {
      deadSelection = deadSelection.slice(0, -1);
    } else {
      break;
    }
    text = compose();
  }

  const autoDropped = ranked.filter((d) => d.source === "auto").length - autoSelection.length;
  const modelDropped = ranked.filter((d) => d.source === "model").length - modelSelection.length;
  const dropped = autoDropped + modelDropped + (allDeadEnds.length - deadSelection.length);
  const tokens = tokenEstimate(text);
  const autoFacts = autoSelection.length;

  recordMetric(db, {
    name: "injection_tokens",
    value: tokens,
    meta: { included: modelSelection.length + autoFacts, dropped },
    task_id: taskId,
    session_id: sessionId,
  });
  recordMetric(db, {
    name: "injection_dropped_count",
    value: dropped,
    task_id: taskId,
    session_id: sessionId,
  });
  recordMetric(db, {
    name: "injection_auto_facts",
    value: autoFacts,
    task_id: taskId,
    session_id: sessionId,
  });

  return {
    text,
    tokens,
    included: [...modelSelection, ...autoSelection, ...deadSelection],
    dropped,
    autoFacts,
    stale,
    verifyTruncated,
  };
}
