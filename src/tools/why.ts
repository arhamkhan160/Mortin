import { getDrawer, listEdges, listVersions, type Drawer, type DrawerVersion, type Edge } from "../core/drawers.ts";
import { jsonBlock, type ToolDeps } from "./context.ts";

export interface WhyResult {
  drawer: Drawer;
  versions: DrawerVersion[];
  edges: Edge[];
}

export function whyTool(deps: ToolDeps, id: string): WhyResult {
  const drawer = getDrawer(deps.db, id);
  if (!drawer) throw new Error(`no drawer with id ${id}`);
  return {
    drawer,
    versions: listVersions(deps.db, id),
    edges: listEdges(deps.db, id),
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
  lines.push(jsonBlock(result));
  return lines.join("\n");
}
