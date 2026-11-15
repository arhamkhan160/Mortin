import type { Db } from "./db.ts";

export type TaskStatus = "open" | "closed";

export interface Task {
  id: string;
  title: string;
  status: TaskStatus;
  hypothesis: string | null;
  next_step: string | null;
  created_at: number;
  closed_at: number | null;
}

/** One line, no control characters; titles are rendered into the system prompt. */
export function cleanTitle(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 80);
}

export function getTask(db: Db, id: string): Task | null {
  const rows = db.all<Task>("SELECT * FROM task WHERE id = ?", id);
  return rows[0] ?? null;
}

/**
 * A task is created from the first prompt of a session. The session id is the
 * task id, which makes capture work even when the model never calls a task tool.
 */
export function ensureTask(db: Db, id: string, title?: string): Task {
  const clean = title === undefined ? null : cleanTitle(title);
  const existing = getTask(db, id);
  if (existing) {
    if (clean !== null && clean.length > 0 && existing.title.startsWith("session ")) {
      db.run("UPDATE task SET title = ? WHERE id = ?", clean, id);
      return { ...existing, title: clean };
    }
    return existing;
  }
  const at = Date.now();
  const resolved = clean !== null && clean.length > 0 ? clean : `session ${id}`;
  db.run(
    "INSERT INTO task (id, title, status, hypothesis, next_step, created_at, closed_at) VALUES (?, ?, 'open', NULL, NULL, ?, NULL)",
    id,
    resolved,
    at,
  );
  return {
    id,
    title: resolved,
    status: "open",
    hypothesis: null,
    next_step: null,
    created_at: at,
    closed_at: null,
  };
}

export interface TaskPatch {
  title?: string;
  status?: TaskStatus;
  hypothesis?: string | null;
  next_step?: string | null;
}

export function updateTask(db: Db, id: string, patch: TaskPatch): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  if (patch.title !== undefined) {
    sets.push("title = ?");
    values.push(cleanTitle(patch.title));
  }
  if (patch.status !== undefined) {
    sets.push("status = ?");
    values.push(patch.status);
    sets.push("closed_at = ?");
    values.push(patch.status === "closed" ? Date.now() : null);
  }
  if (patch.hypothesis !== undefined) {
    sets.push("hypothesis = ?");
    values.push(patch.hypothesis);
  }
  if (patch.next_step !== undefined) {
    sets.push("next_step = ?");
    values.push(patch.next_step);
  }
  if (sets.length === 0) return;
  values.push(id);
  db.run(`UPDATE task SET ${sets.join(", ")} WHERE id = ?`, ...values);
}
