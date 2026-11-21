import { findSymbolRange } from "../core/anchor.ts";
import { insertDrawer, isDrawerKind, validateClaim, findContradictions, type Drawer, type DrawerKind, type DrawerStatus } from "../core/drawers.ts";
import { fingerprintRange } from "../core/fingerprint.ts";
import { headCommit } from "../core/git.ts";
import { fileExists, resolveInside, toVaultPath } from "../core/paths.ts";
import { readFileLines } from "../core/verify.ts";
import { recordMetric } from "../meter/record.ts";
import { jsonBlock, type ToolDeps } from "./context.ts";

export interface RememberInput {
  claim: string;
  file: string;
  symbol?: string;
  line_start?: number;
  line_end?: number;
  kind?: string;
  status?: string;
  why?: string;
  depends_on?: string[];
  task_id?: string | null;
}

export interface RememberResult {
  id: string;
  fingerprint: string;
  status: DrawerStatus;
  warnings: string[];
  claim: string;
  file: string;
  symbol: string | null;
  line_start: number;
  line_end: number;
  kind: DrawerKind;
  created: boolean;
}

export class ToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolInputError";
  }
}

export async function rememberTool(deps: ToolDeps, input: RememberInput): Promise<RememberResult> {
  const claimErrors = validateClaim(input.claim);
  if (claimErrors.length > 0) throw new ToolInputError(claimErrors.join("; "));

  const kind: DrawerKind = input.kind === undefined ? "fact" : (input.kind as DrawerKind);
  if (!isDrawerKind(kind)) throw new ToolInputError(`unknown kind: ${String(input.kind)}`);
  const status: DrawerStatus = input.status === undefined ? "assumed" : (input.status as DrawerStatus);
  if (status !== "verified" && status !== "assumed") {
    throw new ToolInputError("status must be verified or assumed; stale and retired are derived, not written");
  }
  if (kind === "dead_end" && (input.why === undefined || input.why.trim().length === 0)) {
    throw new ToolInputError("kind=dead_end requires why (what failed and why)");
  }

  let resolved: { vaultPath: string; absolute: string };
  try {
    resolved = resolveInside(deps.root, input.file);
  } catch {
    throw new ToolInputError(`file must be repository-relative: ${input.file}`);
  }
  if (!fileExists(resolved.absolute)) throw new ToolInputError(`file does not exist: ${resolved.vaultPath}`);

  const lines = await readFileLines(resolved.absolute);
  if (lines.length === 0) throw new ToolInputError(`file is empty: ${resolved.vaultPath}`);

  const symbol = input.symbol?.trim() || null;
  if (kind === "exists" && !symbol) throw new ToolInputError("kind=exists requires symbol");
  const symbolRange = symbol ? findSymbolRange(lines, symbol) : null;
  if (symbol && !symbolRange) {
    const suggestion = "symbol not found by the regex anchorer; pass line_start/line_end instead";
    throw new ToolInputError(suggestion);
  }

  // An existence claim is about the definition line only, never the body.
  let start = kind === "exists" ? symbolRange!.start : (input.line_start ?? symbolRange?.start ?? 1);
  let end = kind === "exists" ? start : (input.line_end ?? symbolRange?.end ?? Math.min(start + 5, lines.length));
  if (!Number.isInteger(start) || !Number.isInteger(end)) {
    throw new ToolInputError("line_start and line_end must be integers");
  }
  if (start < 1 || end < start || end > lines.length) {
    throw new ToolInputError(`line range ${start}-${end} is outside 1-${lines.length} for ${resolved.vaultPath}`);
  }

  const fingerprint = fingerprintRange(lines, start, end);
  const warnings: string[] = [];

  const contradictions = findContradictions(deps.db, {
    file: resolved.vaultPath,
    line_start: start,
    line_end: end,
    claim: input.claim,
  });
  if (contradictions.length > 0) {
    warnings.push(
      `contradiction: ${contradictions.map((c) => c.id).join(", ")} already verified on this anchor with a different claim`,
    );
  }

  const drawer = insertDrawer(deps.db, {
    task_id: input.task_id === undefined ? (deps.task_id ?? null) : input.task_id,
    kind,
    claim: input.claim,
    file: resolved.vaultPath,
    symbol,
    line_start: start,
    line_end: end,
    fingerprint,
    commit_hash: headCommit(deps.root),
    status,
    source: "model",
    why: input.why,
    depends_on: input.depends_on ?? [],
  });

  recordMetric(deps.db, {
    name: "remember",
    meta: { id: drawer.id, kind, status, source: "model" },
    session_id: deps.session_id ?? null,
    task_id: drawer.task_id,
  });

  return {
    id: drawer.id,
    fingerprint,
    status,
    warnings,
    claim: drawer.claim,
    file: resolved.vaultPath,
    symbol,
    line_start: start,
    line_end: end,
    kind,
    created: true,
  };
}

export function renderRemember(result: RememberResult): string {
  const lines = [
    `remembered ${result.id} (${result.status}, ${result.kind})`,
    `claim: ${result.claim}`,
    `anchor: ${result.file}:${result.line_start}-${result.line_end}${result.symbol ? ` (${result.symbol})` : ""}`,
  ];
  if (result.warnings.length > 0) lines.push(`warnings: ${result.warnings.join(" | ")}`);
  lines.push(jsonBlock(result));
  return lines.join("\n");
}

/** Small helper used by other tools and the CLI. */
export function shortAnchor(d: Pick<Drawer, "file" | "line_start" | "line_end">): string {
  return `${toVaultPath(d.file)}:${d.line_start}-${d.line_end}`;
}
