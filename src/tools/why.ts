import { getDrawer, listEdges, listVersions, type Drawer, type DrawerVersion, type Edge } from "../core/drawers.ts";
import { jsonBlock, type ToolDeps } from "./context.ts";

export interface WhyChainNode {
  drawer: Drawer;
  versions: DrawerVersion[];
  via: string | null;
  depth: number;
}

export interface WhyResult {
  drawer: Drawer;
  versions: DrawerVersion[];
  edges: Edge[];
  chain: WhyChainNode[];
}

const MAX_CHAIN_DEPTH = 8;

/**
 * Full evidence chain: walk edges in both directions, breadth first, so a
 * refuted parent or a dependency is reachable from any drawer. Cycles and deep
 * chains are bounded; the vault is the only input.
 */
function collectChain(db: ToolDeps["db"], rootId: string): WhyChainNode[] {
  const nodes: WhyChainNode[] = [];
  const seen = new Set<string>([rootId]);
  let frontier: Array<{ id: string; via: string | null; depth: number }> = [
    { id: rootId, via: null, depth: 0 },
  ];
  while (frontier.length > 0) {
    const next: Array<{ id: string; via: string | null; depth: number }> = [];
    for (const item of frontier) {
      const drawer = getDrawer(db, item.id);
      if (!drawer) continue;
      nodes.push({
        drawer,
        versions: listVersions(db, item.id),
        via: item.via,
        depth: item.depth,
      });
      if (item.depth >= MAX_CHAIN_DEPTH) continue;
      for (const edge of listEdges(db, item.id)) {
        const other = edge.from_id === item.id ? edge.to_id : edge.from_id;
        if (seen.has(other)) continue;
        seen.add(other);
        next.push({ id: other, via: `${edge.from_id} --${edge.rel}--> ${edge.to_id}`, depth: item.depth + 1 });
      }
    }
    frontier = next;
  }
  return nodes;
}

export function whyTool(deps: ToolDeps, id: string): WhyResult {
  const drawer = getDrawer(deps.db, id);
  if (!drawer) throw new Error(`no drawer with id ${id}`);
  return {
    drawer,
    versions: listVersions(deps.db, id),
    edges: listEdges(deps.db, id),
    chain: collectChain(deps.db, id),
  };
}

export function renderWhy(result: WhyResult): string {
  const d = result.drawer;
  const lines = [
    `${d.id} [${d.status}] ${d.claim}`,
    `source: ${d.source}${d.source === "auto" ? " (derived from bytes read; no version history)" : ""}`,
    `anchor: ${d.file}:${d.line_start}-${d.line_end}${d.symbol ? ` (${d.symbol})` : ""}`,
    `fingerprint: ${d.fingerprint}`,
    `commit: ${d.commit_hash ?? "none (not a git repository, or no commit yet)"}`,
    `kind: ${d.kind}, confidence: ${d.confidence}`,
    `created: ${new Date(d.created_at).toISOString()}, updated: ${new Date(d.updated_at).toISOString()}`,
  ];
  if (d.task_id) lines.push(`task: ${d.task_id}`);
  if (result.versions.length > 0) {
    lines.push("history:");
    for (const v of result.versions) {
      lines.push(
        `  v${v.version} [${v.status}] ${v.claim} — why: ${v.why}${v.at_commit ? ` @ ${v.at_commit.slice(0, 12)}` : ""}`,
      );
    }
  } else {
    lines.push("history: none (auto drawers are updated in place; their history is git)");
  }
  if (result.edges.length > 0) {
    lines.push("edges:");
    for (const e of result.edges) lines.push(`  ${e.from_id} --${e.rel}--> ${e.to_id}`);
  }
  if (result.chain.length > 1) {
    lines.push("chain:");
    for (const node of result.chain.slice(1)) {
      const indent = "  ".repeat(node.depth);
      lines.push(`${indent}${node.drawer.id} [${node.drawer.status}] ${node.drawer.claim} (via ${node.via})`);
      for (const v of node.versions) lines.push(`${indent}  v${v.version} [${v.status}] — why: ${v.why}`);
    }
  }
  lines.push(jsonBlock(result));
  return lines.join("\n");
}
