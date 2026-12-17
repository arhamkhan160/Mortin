import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Db } from "../core/db.ts";
import { recordMetric } from "../meter/record.ts";
import type { HostName } from "./events.ts";

/**
 * `mortin doctor` (H5, §8). Tier is computed from what is present and what
 * hooks have actually reported, never from what a host is documented to do
 * alone: a capability missing at either level lowers the tier (test C9).
 */
export type Tier = 0 | 1 | 2 | 3;
export type DoctorHost = HostName | "opencode";

export interface Capabilities {
  /** Hooks are configured for Mortin (and, where required, trusted). */
  hooks: boolean;
  /** Hook output reaches the model as context. */
  injectContext: boolean;
  /** Native read/grep are hidden so reads go through Mortin's tools. */
  hideReadTools: boolean;
  /** The host lets Mortin write the compaction result. */
  writableCompaction: boolean;
}

export function pickTier(c: Capabilities): Tier {
  if (!c.hooks || !c.injectContext) return 0;
  if (!c.hideReadTools) return 1;
  if (!c.writableCompaction) return 2;
  return 3;
}

/** What each host's docs say it can do (§3). `false` where undocumented. */
export const DOCUMENTED: Record<DoctorHost, { hideReadTools: boolean; writableCompaction: boolean; compactPost: boolean }> = {
  opencode: { hideReadTools: true, writableCompaction: true, compactPost: true },
  claude: { hideReadTools: true, writableCompaction: false, compactPost: true },
  codex: { hideReadTools: false, writableCompaction: false, compactPost: true },
  gemini: { hideReadTools: false, writableCompaction: false, compactPost: false },
  copilot: { hideReadTools: false, writableCompaction: false, compactPost: false },
};

export interface HostReport {
  host: DoctorHost;
  tier: Tier;
  capabilities: Capabilities;
  configFile: string | null;
  observed: { events: string[]; session_id: boolean; tool_response: boolean; transcript_path: boolean; calls: number };
  degraded: string[];
  notes: string[];
}

function readMaybe(file: string): string | null {
  try {
    return existsSync(file) ? readFileSync(file, "utf8") : null;
  } catch {
    return null;
  }
}

function configFor(root: string, host: DoctorHost): { file: string | null; text: string | null } {
  const candidates: Record<DoctorHost, string[]> = {
    opencode: ["opencode.json", "opencode.jsonc"],
    claude: [".claude/settings.json", ".claude/settings.local.json"],
    codex: [".codex/hooks.json"],
    gemini: [".gemini/settings.json"],
    copilot: [".github/hooks/mortin.json"],
  };
  for (const rel of candidates[host]) {
    const text = readMaybe(path.join(root, rel));
    if (text !== null && text.includes(host === "opencode" ? "mortin" : `hook --host ${host}`)) return { file: rel, text };
  }
  return { file: null, text: null };
}

function denies(text: string | null, tools: readonly string[]): boolean {
  if (!text) return false;
  try {
    const deny = (JSON.parse(text) as { permissions?: { deny?: unknown } }).permissions?.deny;
    return Array.isArray(deny) && tools.every((t) => deny.includes(t));
  } catch {
    return false;
  }
}

interface HookEventMeta {
  host?: string;
  event?: string;
  fields?: { session_id?: boolean; tool_response?: boolean; transcript_path?: boolean };
}

function observed(db: Db, host: DoctorHost): HostReport["observed"] {
  const rows = db.all<{ meta: string | null }>("SELECT meta FROM metric WHERE name = 'hook_event' ORDER BY id DESC LIMIT 2000");
  const events = new Set<string>();
  let calls = 0;
  let session_id = false;
  let tool_response = false;
  let transcript_path = false;
  for (const row of rows) {
    let meta: HookEventMeta;
    try {
      meta = JSON.parse(row.meta ?? "{}") as HookEventMeta;
    } catch {
      continue;
    }
    if (meta.host !== host) continue;
    calls++;
    if (meta.event) events.add(meta.event);
    session_id ||= meta.fields?.session_id === true;
    transcript_path ||= meta.fields?.transcript_path === true;
    if (meta.event === "tool.post") tool_response ||= meta.fields?.tool_response === true;
  }
  return { events: [...events].sort(), session_id, tool_response, transcript_path, calls };
}

export function diagnoseHost(root: string, db: Db, host: DoctorHost): HostReport {
  const { file, text } = configFor(root, host);
  const seen = observed(db, host);
  const doc = DOCUMENTED[host];
  const degraded: string[] = [];
  const notes: string[] = [];

  const hooks = file !== null;
  let hideReadTools = doc.hideReadTools && hooks;
  if (host === "claude" && hooks && !denies(text, ["Read", "Grep"])) {
    hideReadTools = false;
    notes.push("native Read/Grep not denied: capture is passive (run setup with --own-read-tools for Tier 2)");
  }
  const caps: Capabilities = {
    hooks,
    injectContext: hooks,
    hideReadTools,
    writableCompaction: doc.writableCompaction && hooks,
  };

  if (!hooks) notes.push("no Mortin hook config found: MCP tools only, nothing captured automatically");
  if (hooks && host !== "opencode") {
    if (seen.calls === 0) notes.push("no hook calls recorded yet: start a session, then run doctor again");
    else {
      if (!seen.events.includes("session.start") && !seen.events.includes("prompt.submit")) {
        // Hooks fire but nothing that injects context has: the chest never reaches the model.
        caps.injectContext = false;
        degraded.push("no session.start or prompt.submit hook observed: chest is never injected");
      }
      if (!seen.session_id) degraded.push("payloads carry no session id: all sessions share one task");
      if (seen.events.includes("tool.post") && !seen.tool_response) notes.push("tool.post carries no tool response (capture hashes from disk anyway)");
    }
  }
  if (host === "codex" && hooks) notes.push("Codex runs hooks only after you review and trust them");
  if (!doc.compactPost && hooks) notes.push("no post-compaction event: the full chest is resent on the next prompt");

  return { host, tier: pickTier(caps), capabilities: caps, configFile: file, observed: seen, degraded, notes };
}

export function runDoctor(root: string, db: Db, hosts: readonly DoctorHost[]): HostReport[] {
  const reports = hosts.map((h) => diagnoseHost(root, db, h));
  const journal = db.all<{ journal_mode?: string }>("PRAGMA journal_mode")[0]?.journal_mode ?? "unknown";
  for (const r of reports) {
    if (db.backend === "sql.js") r.degraded.push("sql.js backend has no cross-process locking: do not run two hosts at once");
    else if (journal.toLowerCase() !== "wal") r.notes.push(`journal_mode is ${journal}, not WAL`);
    recordMetric(db, { name: "host_capabilities", value: r.tier, meta: { host: r.host, capabilities: r.capabilities } });
    if (r.degraded.length > 0) recordMetric(db, { name: "degraded_mode", meta: { host: r.host, reasons: r.degraded } });
  }
  return reports;
}

export function renderDoctor(reports: readonly HostReport[]): string {
  const lines: string[] = [];
  for (const r of reports) {
    lines.push(`${r.host}: Tier ${r.tier}${r.configFile ? ` (${r.configFile})` : ""}`);
    if (r.observed.calls > 0) lines.push(`  observed: ${r.observed.calls} hook calls; events ${r.observed.events.join(", ")}`);
    for (const d of r.degraded) lines.push(`  degraded: ${d}`);
    for (const n of r.notes) lines.push(`  note: ${n}`);
  }
  return lines.join("\n");
}
