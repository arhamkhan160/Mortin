import {
  isDrawerKind,
  queryDrawers,
  type Drawer,
  type DrawerStatus,
} from "../core/drawers.ts";
import { getDrawer } from "../core/drawers.ts";
import { checkDrawer } from "../core/verify.ts";
import { jsonBlock, type ToolDeps } from "./context.ts";

export interface RecallInput {
  query?: string;
  file?: string;
  symbol?: string;
  kind?: string;
  task?: string;
  limit?: number;
}

export interface RecallHit {
  id: string;
  claim: string;
  file: string;
  symbol: string | null;
  line_start: number;
  line_end: number;
  kind: string;
  status: DrawerStatus;
  source: string;
  fingerprint: string;
  age_ms: number;
  updated_at: number;
}

const STATUS_RANK: Record<string, number> = {
  verified: 0,
  assumed: 1,
  suspect: 2,
  stale: 3,
  retired: 4,
};

export function formatAge(ms: number): string {
  if (ms < 60_000) return `${Math.max(0, Math.round(ms / 1000))}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)}h`;
  return `${Math.round(ms / 86_400_000)}d`;
}

/**
 * `recall` returns ranked drawers and triggers the same lazy verification as
 * injection (§12.2). Retired drawers are excluded from ranking (§8).
 */
export async function recallTool(
  deps: ToolDeps,
  input: RecallInput = {},
): Promise<RecallHit[]> {
  const limit = Math.max(1, Math.min(input.limit ?? 8, 20));
  if (input.kind !== undefined && !isDrawerKind(input.kind)) {
    throw new Error(`unknown kind: ${input.kind}`);
  }
  const task = input.task ?? deps.task_id ?? undefined;
  const baseFilter = {
    query: input.query,
    file: input.file,
    symbol: input.symbol,
    kind: input.kind,
    limit: 200,
  };
  const byId = new Map<string, Drawer>();
  if (task === "repo") {
    for (const d of queryDrawers(deps.db, { ...baseFilter, repoOnly: true })) byId.set(d.id, d);
  } else {
    // Repo drawers are shared across tasks and always candidates (§10.1).
    for (const d of queryDrawers(deps.db, { ...baseFilter, repoOnly: true })) byId.set(d.id, d);
    if (task !== undefined) {
      for (const d of queryDrawers(deps.db, { ...baseFilter, task_id: task })) byId.set(d.id, d);
    } else {
      for (const d of queryDrawers(deps.db, baseFilter)) byId.set(d.id, d);
    }
  }
  const drawers = [...byId.values()].filter((d) => d.status !== "retired");

  const verified: Drawer[] = [];
  for (const drawer of drawers) {
    // Verification may flip status; the returned status is the checked one.
    await checkDrawer(deps.db, deps.root, drawer);
    const refreshed = getDrawer(deps.db, drawer.id);
    if (refreshed) verified.push(refreshed);
  }

  const now = Date.now();
  const hits: RecallHit[] = verified
    .filter((d) => d.status !== "retired")
    .sort((a, b) => {
      const byStatus = (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9);
      if (byStatus !== 0) return byStatus;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    })
    .slice(0, limit)
    .map((d) => ({
      id: d.id,
      claim: d.claim,
      file: d.file,
      symbol: d.symbol,
      line_start: d.line_start,
      line_end: d.line_end,
      kind: d.kind,
      status: d.status,
      source: d.source,
      fingerprint: d.fingerprint,
      age_ms: Math.max(0, now - d.updated_at),
      updated_at: d.updated_at,
    }));

  return hits;
}

export function renderRecall(hits: readonly RecallHit[]): string {
  if (hits.length === 0) return `recall: no drawers matched\n${jsonBlock({ drawers: [] })}`;
  const lines = [`recall: ${hits.length} drawer${hits.length === 1 ? "" : "s"}`];
  for (const h of hits) {
    lines.push(
      `- [${h.id}] ${h.status} ${h.kind} ${formatAge(h.age_ms)} — ${h.claim} (${h.file}:${h.line_start}-${h.line_end})`,
    );
  }
  lines.push(jsonBlock({ drawers: hits }));
  return lines.join("\n");
}
