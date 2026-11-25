/**
 * Multi-host §6: every host's hook payload becomes one of a small set of
 * canonical events. The core never sees host names. Field names vary by host
 * and version, so extraction is tolerant (snake_case or camelCase, string or
 * object tool args) and test C1 pins the shapes we have seen.
 */
export const HOSTS = ["claude", "codex", "gemini", "copilot"] as const;
export type HostName = (typeof HOSTS)[number];

export type CanonicalEvent =
  | "session.start"
  | "prompt.submit"
  | "tool.pre"
  | "tool.post"
  | "compact.pre"
  | "compact.post"
  | "session.end";

const EVENTS: Record<HostName, Record<string, CanonicalEvent>> = {
  claude: {
    sessionstart: "session.start",
    userpromptsubmit: "prompt.submit",
    pretooluse: "tool.pre",
    posttooluse: "tool.post",
    precompact: "compact.pre",
    postcompact: "compact.post",
    sessionend: "session.end",
  },
  codex: {
    sessionstart: "session.start",
    userpromptsubmit: "prompt.submit",
    pretooluse: "tool.pre",
    posttooluse: "tool.post",
    precompact: "compact.pre",
    postcompact: "compact.post",
    sessionend: "session.end",
  },
  gemini: {
    sessionstart: "session.start",
    beforeagent: "prompt.submit",
    beforetool: "tool.pre",
    aftertool: "tool.post",
    precompress: "compact.pre",
    sessionend: "session.end",
  },
  copilot: {
    sessionstart: "session.start",
    userpromptsubmitted: "prompt.submit",
    pretooluse: "tool.pre",
    posttooluse: "tool.post",
    precompact: "compact.pre",
    sessionend: "session.end",
  },
};

/** Native event names per host, for config generation. */
export function nativeEvents(host: HostName): Record<CanonicalEvent, string | null> {
  const names: Record<HostName, Record<CanonicalEvent, string | null>> = {
    claude: {
      "session.start": "SessionStart",
      "prompt.submit": "UserPromptSubmit",
      "tool.pre": "PreToolUse",
      "tool.post": "PostToolUse",
      "compact.pre": "PreCompact",
      "compact.post": "PostCompact",
      "session.end": "SessionEnd",
    },
    codex: {
      "session.start": "SessionStart",
      "prompt.submit": "UserPromptSubmit",
      "tool.pre": "PreToolUse",
      "tool.post": "PostToolUse",
      "compact.pre": "PreCompact",
      "compact.post": "PostCompact",
      "session.end": "SessionEnd",
    },
    gemini: {
      "session.start": "SessionStart",
      "prompt.submit": "BeforeAgent",
      "tool.pre": "BeforeTool",
      "tool.post": "AfterTool",
      "compact.pre": "PreCompress",
      "compact.post": null,
      "session.end": "SessionEnd",
    },
    copilot: {
      "session.start": "sessionStart",
      "prompt.submit": "userPromptSubmitted",
      "tool.pre": "preToolUse",
      "tool.post": "postToolUse",
      "compact.pre": "preCompact",
      "compact.post": null,
      "session.end": "sessionEnd",
    },
  };
  return names[host];
}

export function isHost(v: unknown): v is HostName {
  return typeof v === "string" && (HOSTS as readonly string[]).includes(v);
}

export function canonicalEvent(host: HostName, native: string): CanonicalEvent | null {
  return EVENTS[host][native.toLowerCase()] ?? null;
}

export type CanonicalTool =
  | { kind: "read"; path: string; start?: number; end?: number }
  | { kind: "search"; pattern: string; path?: string }
  | { kind: "edit"; path?: string }
  | { kind: "exec"; cmd: string; exit: number | null };

export interface NormalizedEvent {
  host: HostName;
  native: string;
  event: CanonicalEvent;
  sessionId: string | null;
  transcriptPath: string | null;
  cwd: string | null;
  source: string | null;
  prompt: string | null;
  toolName: string | null;
  tool: CanonicalTool | null;
  /** Which optional fields this payload carried; `mortin doctor` reports them. */
  fields: { session_id: boolean; tool_response: boolean; transcript_path: boolean };
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function pick(o: Obj, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function int(v: unknown): number | undefined {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) ? n : undefined;
}

function asObj(v: unknown): Obj {
  if (isObj(v)) return v;
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v) as unknown;
      if (isObj(parsed)) return parsed;
    } catch {
      /* not JSON */
    }
  }
  return {};
}

const READ_TOOLS = new Set(["read", "read_file", "view"]);
const SEARCH_TOOLS = new Set(["grep", "grep_search", "search_file_content", "rg"]);
const EDIT_TOOLS = new Set([
  "edit",
  "write",
  "multiedit",
  "notebookedit",
  "apply_patch",
  "replace",
  "write_file",
  "create",
  "str_replace_editor",
]);
const EXEC_TOOLS = new Set([
  "bash",
  "shell",
  "exec_command",
  "run_shell_command",
  "local_shell",
  "powershell",
]);

function commandText(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) {
    const parts = v as string[];
    // ["bash", "-lc", "cat x"] and friends: the script is the last argument.
    if (parts.length >= 3 && /^(ba|z)?sh$|powershell|pwsh|cmd/i.test(parts[0]!) && /^-\w*c$|^-Command$|^\/c$/i.test(parts[1]!)) {
      return parts.slice(2).join(" ");
    }
    return parts.join(" ");
  }
  return null;
}

function exitCode(response: unknown, payload: Obj): number | null {
  const r = asObj(response);
  const n = int(pick(r, "exit_code", "exitCode", "code", "returncode")) ?? int(pick(payload, "exit_code", "exitCode"));
  return n ?? null;
}

export function normalizeTool(
  host: HostName,
  name: string | null,
  input: Obj,
  response: unknown,
  payload: Obj,
): CanonicalTool | null {
  if (!name) return null;
  // Mortin's own MCP tools record their own rows; capturing them again would double count.
  if (/^mcp__mortin__|^mortin_/i.test(name)) return null;
  const key = name.toLowerCase();
  if (READ_TOOLS.has(key)) {
    const path = str(pick(input, "file_path", "absolute_path", "path", "filePath"));
    if (!path) return null;
    if (key === "view") {
      const range = pick(input, "view_range");
      if (Array.isArray(range) && range.length === 2) {
        const out: CanonicalTool = { kind: "read", path };
        const start = int(range[0]);
        const end = int(range[1]);
        if (start !== undefined && start > 0) out.start = start;
        if (end !== undefined && end > 0) out.end = end; // -1 means "to end of file"
        return out;
      }
      return { kind: "read", path };
    }
    let start = int(pick(input, "offset", "line"));
    // Gemini's read_file offset is 0-based; Claude's Read offset is a 1-based line.
    if (start !== undefined && host === "gemini") start += 1;
    const limit = int(pick(input, "limit"));
    const out: CanonicalTool = { kind: "read", path };
    if (start !== undefined) out.start = Math.max(1, start);
    if (limit !== undefined) out.end = (out.start ?? 1) + limit - 1;
    return out;
  }
  if (SEARCH_TOOLS.has(key)) {
    const pattern = str(pick(input, "pattern", "query", "regex"));
    if (!pattern) return null;
    const path = str(pick(input, "path", "dir_path", "directory"));
    return path ? { kind: "search", pattern, path } : { kind: "search", pattern };
  }
  if (EDIT_TOOLS.has(key)) {
    const path = str(pick(input, "file_path", "absolute_path", "path", "filePath", "notebook_path"));
    return path ? { kind: "edit", path } : { kind: "edit" };
  }
  if (EXEC_TOOLS.has(key)) {
    const cmd = commandText(pick(input, "command", "cmd", "script"));
    if (!cmd) return null;
    return { kind: "exec", cmd, exit: exitCode(response, payload) };
  }
  return null;
}

/** `native` is the event name from the command line; the payload may also name it. */
export function normalizeEvent(host: HostName, native: string | null, raw: unknown): NormalizedEvent | null {
  const payload = asObj(raw);
  const name = native ?? str(pick(payload, "hook_event_name", "hookEventName", "event"));
  if (!name) return null;
  const event = canonicalEvent(host, name);
  if (!event) return null;
  const toolName = str(pick(payload, "tool_name", "toolName"));
  const input = asObj(pick(payload, "tool_input", "toolInput", "toolArgs", "input"));
  const response = pick(payload, "tool_response", "toolResponse", "toolResult");
  const sessionId = str(pick(payload, "session_id", "sessionId"));
  const transcriptPath = str(pick(payload, "transcript_path", "transcriptPath"));
  return {
    host,
    native: name,
    event,
    sessionId,
    transcriptPath,
    cwd: str(pick(payload, "cwd")),
    source: str(pick(payload, "source", "trigger")),
    prompt: str(pick(payload, "prompt", "userPrompt", "user_prompt")),
    toolName,
    tool: event === "tool.post" || event === "tool.pre" ? normalizeTool(host, toolName, input, response, payload) : null,
    fields: {
      session_id: sessionId !== null,
      tool_response: response !== undefined,
      transcript_path: transcriptPath !== null,
    },
  };
}
