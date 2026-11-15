import { findSymbolRange } from "../core/anchor.ts";
import { TASK_SENTINEL, insertDrawer, validateClaim } from "../core/drawers.ts";
import { fingerprintRange, sha16 } from "../core/fingerprint.ts";
import { headCommit } from "../core/git.ts";
import { fileExists, resolveInside } from "../core/paths.ts";
import { readFileLines } from "../core/verify.ts";
import { recordMetric } from "../meter/record.ts";
import { jsonBlock, type ToolDeps } from "./context.ts";

export interface DeadEndInput {
  attempt: string;
  why_failed: string;
  files?: string[];
  task_id?: string | null;
}

export interface DeadEndResult {
  id: string;
  claim: string;
  why: string;
  file: string;
  fingerprint: string;
  warnings: string[];
}

/**
 * `dead_end` is a thin wrapper over remember(kind="dead_end") (§12.5).
 * `why_failed` is mandatory: a dead end without a reason is useless.
 */
export async function deadEndTool(deps: ToolDeps, input: DeadEndInput): Promise<DeadEndResult> {
  const claim = input.attempt?.trim();
  const why = input.why_failed?.trim();
  const errors = validateClaim(claim);
  if (errors.length > 0) throw new Error(errors.join("; "));
  if (!why) throw new Error("dead_end requires why_failed: the reason the attempt failed");

  const files = (input.files ?? []).map((f) => f.trim()).filter((f) => f.length > 0);
  if (files.length === 0) {
    // No file anchor is available. The task sentinel keeps the NOT NULL file
    // column valid and is skipped by staleness checks; it retires with the task.
    const drawer = insertDrawer(deps.db, {
      task_id: input.task_id === undefined ? (deps.task_id ?? null) : input.task_id,
      kind: "dead_end",
      claim,
      file: TASK_SENTINEL,
      symbol: null,
      line_start: 1,
      line_end: 1,
      fingerprint: sha16(""),
      commit_hash: headCommit(deps.root),
      status: "assumed",
      source: "model",
      why,
    });
    recordMetric(deps.db, { name: "dead_end", meta: { id: drawer.id } });
    return { id: drawer.id, claim, why, file: TASK_SENTINEL, fingerprint: drawer.fingerprint, warnings: [] };
  }

  let target: { vaultPath: string; absolute: string };
  try {
    target = resolveInside(deps.root, files[0]!);
  } catch {
    throw new Error(`dead_end file must be repository-relative: ${files[0]}`);
  }
  if (!fileExists(target.absolute)) throw new Error(`file does not exist: ${target.vaultPath}`);
  const lines = await readFileLines(target.absolute);
  if (lines.length === 0) throw new Error(`file is empty: ${target.vaultPath}`);

  const start = 1;
  const end = Math.min(start + 5, lines.length);
  const fingerprint = fingerprintRange(lines, start, end);
  const drawer = insertDrawer(deps.db, {
    task_id: input.task_id === undefined ? (deps.task_id ?? null) : input.task_id,
    kind: "dead_end",
    claim,
    file: target.vaultPath,
    symbol: null,
    line_start: start,
    line_end: end,
    fingerprint,
    commit_hash: headCommit(deps.root),
    status: "assumed",
    source: "model",
    why,
  });
  recordMetric(deps.db, { name: "dead_end", meta: { id: drawer.id } });
  return { id: drawer.id, claim, why, file: target.vaultPath, fingerprint: drawer.fingerprint, warnings: [] };
}

export function renderDeadEnd(result: DeadEndResult): string {
  return [
    `dead end recorded: ${result.id}`,
    `attempt: ${result.claim}`,
    `why it failed: ${result.why}`,
    `anchor: ${result.file}`,
    jsonBlock(result),
  ].join("\n");
}
