import { TASK_SENTINEL, type Drawer } from "../core/drawers.ts";

export interface RankContext {
  files: ReadonlySet<string>;
  symbols: ReadonlySet<string>;
}

function recency(d: Drawer, min: number, max: number): number {
  if (max <= min) return 1;
  return (d.updated_at - min) / (max - min);
}

/**
 * §10.1 score, tie-broken by id ascending so the same vault state always
 * produces the same chest bytes.
 */
export function scoreDrawer(drawer: Drawer, ctx: RankContext, minAt: number, maxAt: number): number {
  const inTurn = drawer.file !== TASK_SENTINEL && ctx.files.has(drawer.file);
  const symbolHit = drawer.symbol !== null && ctx.symbols.has(drawer.symbol);
  let score = 0;
  if (inTurn) score += 3.0;
  if (drawer.kind === "hypothesis") score += 2.0;
  if (drawer.kind === "dead_end") score += 2.0;
  if (drawer.kind === "gotcha") score += 1.5;
  if (symbolHit) score += 1.0;
  score += 0.5 * recency(drawer, minAt, maxAt);
  if (drawer.status === "assumed") score -= 0.5;
  if (drawer.source === "auto") score -= 0.3;
  if (drawer.kind === "fact" && drawer.source === "auto" && !inTurn) score -= 0.5;
  return score;
}

export function rankDrawers(drawers: readonly Drawer[], ctx: RankContext): Drawer[] {
  if (drawers.length === 0) return [];
  let minAt = Number.POSITIVE_INFINITY;
  let maxAt = 0;
  for (const d of drawers) {
    minAt = Math.min(minAt, d.updated_at);
    maxAt = Math.max(maxAt, d.updated_at);
  }
  const scored = drawers.map((drawer) => ({
    drawer,
    score: scoreDrawer(drawer, ctx, minAt, maxAt),
  }));
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.drawer.id < b.drawer.id ? -1 : a.drawer.id > b.drawer.id ? 1 : 0;
  });
  return scored.map((s) => s.drawer);
}

/** Last N distinct paths from the turn's access rows, most recent first. */
export function turnFiles(paths: readonly string[], window = 8): Set<string> {
  const out = new Set<string>();
  for (let i = paths.length - 1; i >= 0 && out.size < window; i--) out.add(paths[i]!);
  return out;
}

export function turnSymbols(symbols: readonly (string | null)[], window = 8): Set<string> {
  const out = new Set<string>();
  for (let i = symbols.length - 1; i >= 0 && out.size < window; i--) {
    const s = symbols[i];
    if (s !== null && s.length > 0) out.add(s);
  }
  return out;
}
