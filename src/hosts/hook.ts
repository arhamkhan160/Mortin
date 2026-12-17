import { realpathSync } from "node:fs";
import path from "node:path";
import { openSharedVault, type Db } from "../core/db.ts";
import { repoRoot } from "../core/git.ts";
import { setProvenance } from "../core/provenance.ts";
import { readFileLines } from "../core/verify.ts";
import { alreadyReadFiles } from "../capture/access.ts";
import { MAX_READ_LIMIT, readCode, searchCode } from "../capture/read-tools.ts";
import { sweepAccess } from "../compaction/sweep.ts";
import { renderSummary } from "../compaction/summary.ts";
import { chestDelta, recordFullChest } from "../inject/delta.ts";
import { recordMetric } from "../meter/record.ts";
import { loadConfig, vaultPath, type MortinConfig } from "../plugin/config.ts";
import { MortinRuntime } from "../plugin/runtime.ts";
import type { ToolDeps } from "../tools/context.ts";
import { normalizeEvent, type CanonicalTool, type HostName, type NormalizedEvent } from "./events.ts";
import { classifyShell } from "./shell.ts";

interface HookSessionRow {
  session_id: string;
  last_access_id: number;
  edit_state: string | null;
  needs_full: number;
}

export interface HookInput {
  host: HostName;
  /** Native event name; when omitted the payload's `hook_event_name` is used. */
  event?: string | null;
  payload: unknown;
  root?: string;
  /** Overrides merged on top of mortin.json (tests). */
  config?: unknown;
}

export interface HookResult {
  stdout: string;
  event: NormalizedEvent | null;
  /** The context text handed to the host, before host-specific wrapping. */
  context: string | null;
}

/** Host path (absolute or cwd-relative) to a repo-relative path, or null if outside. */
export function repoRelative(root: string, cwd: string | null, p: string): string | null {
  const abs = path.isAbsolute(p) ? p : path.resolve(cwd ?? root, p);
  // Windows 8.3 short names (C:\Users\RUNNER~1) or symlinks differ from git's root as text.
  return inside(root, abs) ?? inside(realPath(root), realPath(abs));
}

function inside(root: string, abs: string): string | null {
  const rel = path.relative(root, abs);
  if (rel.length === 0 || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.replace(/\\/g, "/");
}

// ponytail: a deleted file can't be resolved, so a short-name path to it stays unmapped.
function realPath(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

function loadSession(db: Db, runtime: MortinRuntime, sessionId: string): HookSessionRow {
  const row = db.all<HookSessionRow>("SELECT * FROM hook_session WHERE session_id = ?", sessionId)[0];
  const session = runtime.ensureSession(sessionId);
  if (!row) return { session_id: sessionId, last_access_id: 0, edit_state: null, needs_full: 1 };
  session.lastAccessId = Number(row.last_access_id);
  if (row.edit_state) {
    try {
      const parsed = JSON.parse(row.edit_state) as { initialized: boolean; signatures: [string, string][] };
      session.edits = { initialized: parsed.initialized, signatures: new Map(parsed.signatures) };
    } catch {
      /* a bad row only costs one re-initialised diff */
    }
  }
  return row;
}

function saveSession(db: Db, runtime: MortinRuntime, host: HostName, agent: string, sessionId: string, needsFull: boolean): void {
  const session = runtime.ensureSession(sessionId);
  const editState = JSON.stringify({ initialized: session.edits.initialized, signatures: [...session.edits.signatures] });
  db.run(
    `INSERT INTO hook_session (session_id, host, agent, last_access_id, edit_state, needs_full, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET host = excluded.host, agent = excluded.agent,
       last_access_id = excluded.last_access_id, edit_state = excluded.edit_state,
       needs_full = excluded.needs_full, updated_at = excluded.updated_at`,
    sessionId,
    host,
    agent,
    session.lastAccessId,
    editState,
    needsFull ? 1 : 0,
    Date.now(),
  );
}

async function captureRead(deps: ToolDeps, rel: string, start?: number, end?: number, tail?: number): Promise<void> {
  let offset = start ?? 1;
  if (tail !== undefined) {
    const lines = await readFileLines(path.resolve(deps.root, rel));
    offset = Math.max(1, lines.length - tail + 1);
  }
  const limit = end !== undefined ? Math.max(1, end - offset + 1) : MAX_READ_LIMIT;
  // §7.3: hash the anchored range from disk at hook time; the host's response is not trusted.
  await readCode(deps, { file: rel, offset, limit: Math.min(limit, MAX_READ_LIMIT) });
}

async function capture(deps: ToolDeps, cwd: string | null, tool: CanonicalTool, sessionId: string): Promise<void> {
  const rel = (p: string | undefined): string | null => (p ? repoRelative(deps.root, cwd, p) : null);
  if (tool.kind === "read") {
    const r = rel(tool.path);
    if (r) await captureRead(deps, r, tool.start, tool.end);
    return;
  }
  if (tool.kind === "search") {
    const r = tool.path ? rel(tool.path) : ".";
    // ponytail: re-runs the search with git grep -E; flags such as -i are not mirrored.
    if (r) await searchCode(deps, { pattern: tool.pattern, path: r });
    return;
  }
  if (tool.kind === "edit") return; // The VCS diff is the source of truth; synced on the next chest.
  for (const action of classifyShell(tool.cmd)) {
    try {
      if (action.kind === "test") {
        recordMetric(deps.db, {
          name: "test_run",
          value: tool.exit === null ? -1 : tool.exit === 0 ? 1 : 0,
          meta: { cmd: action.cmd.slice(0, 200), exit: tool.exit },
          task_id: sessionId,
          session_id: sessionId,
        });
      } else if (action.kind === "read") {
        const r = rel(action.path);
        if (r) await captureRead(deps, r, action.start, action.end, action.tail);
      } else {
        const r = action.path ? rel(action.path) : ".";
        if (r) await searchCode(deps, { pattern: action.pattern, path: r });
      }
    } catch {
      /* one unreadable path must not drop the rest of the command */
    }
  }
}

function wrap(event: NormalizedEvent, text: string | null): string {
  if (!text) return "";
  if (event.event === "compact.pre") {
    // Only Claude Code and Codex let PreCompact stdout steer the summary.
    return event.host === "claude" || event.host === "codex" ? text : "";
  }
  if (event.event !== "session.start" && event.event !== "prompt.submit") return "";
  if (event.host === "copilot") return JSON.stringify({ additionalContext: text });
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event.native, additionalContext: text } });
}

async function dispatch(
  runtime: MortinRuntime,
  config: MortinConfig,
  event: NormalizedEvent,
  sessionId: string,
  state: { needsFull: boolean },
): Promise<string | null> {
  const db = runtime.db;
  const fullChest = async (): Promise<string | null> => {
    runtime.ensureSession(sessionId).lastAccessId = 0;
    const result = await runtime.buildChest(sessionId);
    recordFullChest(db, sessionId, result.included);
    state.needsFull = false;
    const hasContent = result.included.length > 0 || alreadyReadFiles(db, sessionId).length > 0;
    return hasContent ? result.text : null;
  };

  switch (event.event) {
    case "session.start":
      return fullChest();
    case "prompt.submit": {
      runtime.ensureTask(sessionId, event.prompt ?? undefined);
      if (state.needsFull) return fullChest();
      const result = await runtime.buildChest(sessionId);
      return chestDelta(db, sessionId, result.included).text;
    }
    case "tool.post": {
      if (!event.tool) return null;
      runtime.ensureTask(sessionId);
      const deps: ToolDeps = { db, root: runtime.root, config, session_id: sessionId, task_id: sessionId };
      await capture(deps, event.cwd, event.tool, sessionId);
      return null;
    }
    case "compact.pre": {
      const task = runtime.ensureTask(sessionId);
      if (config.capture.sweepOnCompaction) {
        await sweepAccess({ db, root: runtime.root, config, task_id: task.id, session_id: task.id });
      }
      // The host's compaction drops what it showed; resync on the next chance.
      state.needsFull = true;
      return `When summarising, keep these Mortin records and the user's constraints verbatim:\n${renderSummary(db, task.id, config)}`;
    }
    case "compact.post":
      state.needsFull = true;
      return null;
    default:
      return null;
  }
}

/**
 * One host hook call: host JSON in, host JSON out. Never throws and never
 * fails the host; problems go to stderr and the host proceeds without Mortin.
 */
export async function runHook(input: HookInput): Promise<HookResult> {
  const event = normalizeEvent(input.host, input.event ?? null, input.payload);
  if (!event) return { stdout: "", event: null, context: null };
  const root = path.resolve(input.root ?? repoRoot(event.cwd ?? process.cwd()));
  const loaded = loadConfig(root, input.config);
  const agent = process.env.MORTIN_AGENT || input.host;
  setProvenance({ host: input.host, agent });
  const vault = await openSharedVault(vaultPath(root, loaded.config));
  try {
    const runtime = new MortinRuntime({ db: vault.db, root, config: loaded.config });
    // A host without a session id still gets capture, under one shared id.
    const sessionId = event.sessionId ?? `${input.host}-unknown`;
    const row = loadSession(vault.db, runtime, sessionId);
    const state = { needsFull: row.needs_full === 1 };
    recordMetric(vault.db, {
      name: "hook_event",
      meta: { host: input.host, event: event.event, tool: event.toolName, fields: event.fields },
      task_id: sessionId,
      session_id: sessionId,
    });
    const context = await dispatch(runtime, loaded.config, event, sessionId, state);
    saveSession(vault.db, runtime, input.host, agent, sessionId, state.needsFull);
    return { stdout: wrap(event, context), event, context };
  } finally {
    vault.db.close();
  }
}
