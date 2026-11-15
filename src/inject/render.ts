import type { Drawer } from "../core/drawers.ts";
import { TASK_SENTINEL } from "../core/drawers.ts";
import type { ReadFileSummary, UnsweptCounts } from "../capture/access.ts";
import { plural, tokenEstimate } from "./budget.ts";

export const READ_BLOCK_FILE_CAP = 8;
export const READ_BLOCK_TOKEN_CAP = 150;

export function sanitize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function anchorText(d: Pick<Drawer, "file" | "line_start" | "line_end">): string {
  if (d.file === TASK_SENTINEL) return "";
  return ` (${d.file}:${d.line_start}-${d.line_end})`;
}

export function drawerLine(drawer: Drawer): string {
  return `- [${drawer.id}] ${sanitize(drawer.claim)}${anchorText(drawer)}`;
}

export interface ReadEntry {
  path: string;
  line_start: number | null;
  line_end: number | null;
}

export function rangeText(entry: ReadEntry): string {
  if (entry.line_start === null || entry.line_start <= 0) return entry.path;
  const end = entry.line_end === null || entry.line_end < entry.line_start ? entry.line_start : entry.line_end;
  return entry.line_start === end
    ? `${entry.path}:${entry.line_start}`
    : `${entry.path}:${entry.line_start}-${end}`;
}

/**
 * The already-read block is capped at 8 files and 150 tokens and is always
 * included ahead of auto facts (§10.2). Returns the files that fit.
 */
export function readBlockLines(
  files: readonly ReadFileSummary[],
  unswept: UnsweptCounts,
): { lines: string[]; files: ReadFileSummary[] } {
  const selected: ReadFileSummary[] = [];
  const lines: string[] = [];
  for (const file of files.slice(0, READ_BLOCK_FILE_CAP)) {
    const candidate = `- ${rangeText(file)}`;
    const next = [...lines, candidate];
    if (tokenEstimate(`read this task (do not re-read unless the fingerprint changed):\n${next.join("\n")}`) > READ_BLOCK_TOKEN_CAP) {
      break;
    }
    lines.push(candidate);
    selected.push(file);
  }
  if (selected.length === 0) return { lines: [], files: [] };
  if (unswept.reads > 0 || unswept.edits > 0) {
    const unrecorded = `- unrecorded: ${plural(unswept.reads, "read")}, ${plural(unswept.edits, "edit")} since last checkpoint`;
    const withCount = [...lines, unrecorded];
    if (
      tokenEstimate(
        `read this task (do not re-read unless the fingerprint changed):\n${withCount.join("\n")}`,
      ) <= READ_BLOCK_TOKEN_CAP
    ) {
      lines.push(unrecorded);
    }
  }
  return { lines, files: selected };
}

export interface ChestSections {
  header: string[];
  verified: readonly Drawer[];
  assumed: readonly Drawer[];
  readLines: readonly string[];
  deadEnds: readonly Drawer[];
  staleCount: number;
}

export function renderChest(sections: ChestSections): string {
  const lines: string[] = ["<chest>", ...sections.header];
  if (sections.verified.length > 0) {
    lines.push("verified:");
    for (const d of sections.verified) lines.push(drawerLine(d));
  }
  if (sections.assumed.length > 0) {
    lines.push("assumed (needs verification):");
    for (const d of sections.assumed) lines.push(drawerLine(d));
  }
  if (sections.readLines.length > 0) {
    lines.push("read this task (do not re-read unless the fingerprint changed):");
    lines.push(...sections.readLines);
  }
  if (sections.deadEnds.length > 0) {
    lines.push("dead ends (do not retry):");
    for (const d of sections.deadEnds) lines.push(drawerLine(d));
  }
  if (sections.staleCount > 0) {
    lines.push(`stale (call verify before trusting): ${sections.staleCount}`);
  }
  lines.push("</chest>");
  return lines.join("\n");
}
