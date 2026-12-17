import type { Db } from "../core/db.ts";
import { getTask, type Task } from "../core/tasks.ts";
import { TASK_SENTINEL, type Drawer } from "../core/drawers.ts";
import { alreadyReadFiles, type ReadFileSummary } from "../capture/access.ts";
import { rangeText, sanitize, untrustedText } from "../inject/render.ts";
import { plural, tokenEstimate } from "../inject/budget.ts";
import type { MortinConfig } from "../plugin/config.ts";

/** §11 renders two spaces before the anchor; the chest uses one (§10.3). */
function summaryAnchor(d: Pick<Drawer, "file" | "line_start" | "line_end">): string {
  if (d.file === TASK_SENTINEL) return "";
  return `  (${d.file}:${d.line_start}-${d.line_end})`;
}

interface DeadEndRow extends Drawer {
  why: string | null;
}

interface SummaryCounts {
  total: number;
  verified: number;
  assumed: number;
  stale: number;
  auto: number;
  accesses: number;
  unswept: number;
}

/**
 * Deterministic compaction summary (§11). Every line is either a drawer row,
 * an access row, a task column, or a count; no transcript, no model call, and
 * no session-only identifier.
 */
export function renderSummary(db: Db, taskId: string, config: MortinConfig): string {
  const task: Task | null = getTask(db, taskId);
  const rows = db.all<Drawer>(
    "SELECT * FROM drawer WHERE task_id = ? AND status <> 'retired' ORDER BY id ASC",
    taskId,
  );
  const verifiedModel = rows.filter((d) => d.status === "verified" && d.source === "model");
  let verifiedAuto = rows.filter((d) => d.status === "verified" && d.source === "auto");
  let assumed = rows.filter((d) => d.status === "assumed" && d.kind !== "dead_end");
  const deadEnds = db.all<DeadEndRow>(
    `SELECT d.*,
       (SELECT v.why FROM drawer_version v WHERE v.drawer_id = d.id ORDER BY v.version ASC LIMIT 1) AS why
     FROM drawer d
     WHERE d.task_id = ? AND d.kind = 'dead_end' AND d.status IN ('verified', 'assumed')
     ORDER BY d.id ASC`,
    taskId,
  );
  let dead = [...deadEnds];
  let read = alreadyReadFiles(db, taskId);
  let next = task?.next_step && task.next_step.trim().length > 0 ? sanitize(task.next_step) : "";

  const counts = countSummary(db, taskId, rows);

  const compose = (): string => {
    const lines: string[] = [];
    if (task) {
      lines.push("## Task", `${sanitize(task.title)} — status ${task.status}`, "");
    }
    const verified = [...verifiedModel, ...verifiedAuto];
    if (verified.length > 0) {
      lines.push("## Verified");
      for (const d of verified) lines.push(`- ${untrustedText(d.claim)}${summaryAnchor(d)}`);
      lines.push("");
    }
    if (assumed.length > 0) {
      lines.push("## Assumed / open questions");
      for (const d of assumed) {
        lines.push(`- ${untrustedText(d.claim)}${summaryAnchor(d)} — needs verification`);
      }
      lines.push("");
    }
    if (read.length > 0) {
      lines.push("## Already read in this task");
      for (const f of read) {
        lines.push(`- ${rangeText(f)}${readCounts(f)}`);
      }
      lines.push("");
    }
    if (dead.length > 0) {
      lines.push("## Dead ends — do not retry");
      for (const d of dead) {
        lines.push(`- ${untrustedText(d.claim)}  (why: ${untrustedText(d.why ?? "no reason recorded")})`);
      }
      lines.push("");
    }
    if (next.length > 0) {
      lines.push("## Next step", next, "");
    }
    lines.push(
      "## Counts",
      `drawers: ${counts.total} total, ${counts.verified} verified, ${counts.assumed} assumed, ${counts.stale} stale, ${counts.auto} auto`,
      `accesses: ${counts.accesses} total, ${counts.unswept} unswept`,
    );
    return lines.join("\n");
  };

  let text = compose();
  while (tokenEstimate(text) > config.compactionBudgetTokens) {
    if (read.length > 0) {
      read = read.slice(0, -1);
    } else if (verifiedAuto.length > 0) {
      verifiedAuto = verifiedAuto.slice(0, -1);
    } else if (assumed.length > 0) {
      assumed = assumed.slice(0, -1);
    } else if (dead.length > 0) {
      dead = dead.slice(0, -1);
    } else if (next.length > 0) {
      next = "";
    } else if (verifiedModel.length > 0) {
      verifiedModel.pop();
    } else {
      break;
    }
    text = compose();
  }
  return text;
}

function readCounts(file: ReadFileSummary): string {
  return `  (${plural(file.reads, "read")}, ${plural(file.edits, "edit")})`;
}

function countSummary(db: Db, taskId: string, rows: readonly Drawer[]): SummaryCounts {
  const counts: SummaryCounts = {
    total: 0,
    verified: 0,
    assumed: 0,
    stale: 0,
    auto: 0,
    accesses: 0,
    unswept: 0,
  };
  for (const d of rows) {
    counts.total++;
    if (d.status === "verified") counts.verified++;
    else if (d.status === "assumed") counts.assumed++;
    else if (d.status === "stale") counts.stale++;
    if (d.source === "auto") counts.auto++;
  }
  const access = db.all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM access WHERE task_id IS ?",
    taskId,
  )[0];
  const unswept = db.all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM access WHERE task_id IS ? AND swept = 0",
    taskId,
  )[0];
  counts.accesses = Number(access?.n ?? 0);
  counts.unswept = Number(unswept?.n ?? 0);
  return counts;
}
