import { ensureTask } from "../core/tasks.ts";
import { recordMetric } from "../meter/record.ts";
import { rememberTool, renderRemember, type RememberInput } from "../tools/remember.ts";
import { recallTool, renderRecall, type RecallInput } from "../tools/recall.ts";
import { verifyTool, renderVerify } from "../tools/verify.ts";
import { deadEndTool, renderDeadEnd } from "../tools/dead-end.ts";
import { whyTool, renderWhy } from "../tools/why.ts";
import { checkAssumptions } from "../guard/assumptions.ts";
import { checkPatchSize } from "../guard/patch-size.ts";
import type { ToolDeps } from "../tools/context.ts";
import {
  readCode,
  renderReadCode,
  renderSearchCode,
  searchCode,
  type ReadCodeInput,
  type SearchCodeInput,
} from "../capture/read-tools.ts";
import type { MortinRuntime } from "./runtime.ts";
import type {
  MortinToolContext,
  MortinToolEditor,
  MortinToolInfo,
  MortinToolResult,
  Registration,
} from "./host.ts";

const STRING = { type: "string" };

function objectSchema(
  properties: Record<string, unknown>,
  required: readonly string[],
): Record<string, unknown> {
  return {
    type: "object",
    properties,
    required: [...required],
    additionalProperties: false,
  };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function depsFor(runtime: MortinRuntime, context: MortinToolContext): ToolDeps {
  const session_id = context.sessionID;
  ensureTask(runtime.db, session_id);
  return {
    db: runtime.db,
    root: runtime.root,
    config: runtime.config,
    session_id,
    task_id: session_id,
  };
}

function safe(execute: () => Promise<MortinToolResult>): Promise<MortinToolResult> {
  return execute().catch((err: unknown) => ({
    content: `error: ${errorMessage(err)}`,
    metadata: { error: true },
  }));
}

/** Every tool the plugin exposes. Additions stop here; hooks stay wiring only. */
export function mortinTools(runtime: MortinRuntime): MortinToolInfo[] {
  return [
    {
      name: "read_code",
      description:
        "Read a file with line numbers. Records the physical read so the chest can show what this task already read. Replaces the native read tool.",
      input: objectSchema(
        {
          file: { ...STRING, description: "repository-relative path" },
          offset: { type: "integer", minimum: 1, description: "1-based first line (default 1)" },
          limit: { type: "integer", minimum: 1, maximum: 2000, description: "max lines (default 400)" },
        },
        ["file"],
      ),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const output = await readCode(deps, raw as ReadCodeInput);
          return {
            content: renderReadCode(output),
            metadata: {
              file: output.file,
              line_start: output.line_start,
              line_end: output.line_end,
              truncated: output.truncated,
            },
          };
        }),
    },
    {
      name: "search_code",
      description:
        "Search the repository with git grep -E, recording one access per matching file. Replaces the native grep tool.",
      input: objectSchema(
        {
          pattern: { ...STRING, description: "extended regular expression" },
          path: { ...STRING, description: "repository-relative file or directory (default repo root)" },
          max_results: { type: "integer", minimum: 1, maximum: 200, description: "default 60" },
        },
        ["pattern"],
      ),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const output = await searchCode(deps, raw as SearchCodeInput);
          return {
            content: renderSearchCode(output),
            metadata: {
              matches: output.matches.length,
              files: output.files,
              truncated: output.truncated,
            },
          };
        }),
    },
    {
      name: "remember",
      description:
        "Store a falsifiable claim anchored to code. Optional enrichment: capture already records reads. Use for hypotheses, gotchas, and conclusions that required reasoning.",
      input: objectSchema(
        {
          claim: { ...STRING, description: "one sentence, falsifiable" },
          file: { ...STRING, description: "repository-relative path" },
          symbol: STRING,
          line_start: { type: "integer", minimum: 1 },
          line_end: { type: "integer", minimum: 1 },
          kind: {
            type: "string",
            enum: ["fact", "gotcha", "dead_end", "hypothesis", "plan", "architecture", "exists"],
            description: "exists = the symbol is defined in this file (needs symbol); it stays true while the symbol does",
          },
          status: { type: "string", enum: ["verified", "assumed"] },
          why: { ...STRING, description: "required when kind=dead_end" },
          depends_on: { type: "array", items: STRING },
          shared: {
            type: "boolean",
            description: "store as a repository drawer, shown to every session and every agent that touches the file",
          },
        },
        ["claim", "file"],
      ),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const { shared, ...input } = raw as RememberInput & { shared?: boolean };
          const result = await rememberTool(deps, shared === true ? { ...input, task_id: null } : input);
          return {
            content: renderRemember(result),
            metadata: { id: result.id, status: result.status, fingerprint: result.fingerprint },
          };
        }),
    },
    {
      name: "recall",
      description:
        "Search the chest for drawers. Triggers lazy verification. Defaults to the current task plus shared repo drawers.",
      input: objectSchema(
        {
          query: { ...STRING, description: "substring over claim" },
          file: STRING,
          symbol: STRING,
          kind: STRING,
          task: { ...STRING, description: "task id, or repo for shared drawers" },
          limit: { type: "integer", minimum: 1, maximum: 20 },
        },
        [],
      ),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const hits = await recallTool(deps, raw as RecallInput);
          return { content: renderRecall(hits), metadata: { count: hits.length } };
        }),
    },
    {
      name: "verify",
      description: "Re-derive one drawer against current code. Never trusts a cached fingerprint.",
      input: objectSchema({ id: STRING, note: STRING }, ["id"]),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const input = raw as { id: string; note?: string };
          const result = await verifyTool(deps, input);
          return {
            content: renderVerify(result),
            metadata: {
              id: result.id,
              previous_status: result.previous_status,
              new_status: result.new_status,
            },
          };
        }),
    },
    {
      name: "why",
      description: "Print the evidence chain for one drawer: claim, anchor, fingerprint, commit, history.",
      input: objectSchema({ id: STRING }, ["id"]),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const id = (raw as { id: string }).id;
          const result = whyTool(deps, id);
          return { content: renderWhy(result), metadata: { id } };
        }),
    },
    {
      name: "dead_end",
      description:
        "Record a failed attempt and why it failed. Call this immediately when a fix does not work; stopping retries is the highest-value behaviour.",
      input: objectSchema(
        {
          attempt: STRING,
          why_failed: STRING,
          files: { type: "array", items: STRING },
        },
        ["attempt", "why_failed"],
      ),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const input = raw as { attempt: string; why_failed: string; files?: string[] };
          const result = await deadEndTool(deps, { ...input, task_id: deps.task_id });
          return { content: renderDeadEnd(result), metadata: { id: result.id } };
        }),
    },
    {
      name: "intend_edit",
      description:
        "Soft guardrail before a multi-file edit. Refuses when the patch is too large or too many assumptions are open.",
      input: objectSchema({ files: { type: "array", items: STRING }, reason: STRING }, ["files", "reason"]),
      execute: (raw, context) =>
        safe(async () => {
          const deps = depsFor(runtime, context);
          const input = raw as { files: string[]; reason: string };
          const size = checkPatchSize(
            Array.isArray(input.files) ? input.files : [],
            runtime.config.patchFileLimit,
          );
          const assumptions = checkAssumptions(
            runtime.db,
            deps.task_id ?? null,
            runtime.config.assumptionBudget,
          );
          const violations: string[] = [];
          if (!size.allowed) violations.push(size.message);
          if (assumptions.exceeded) {
            violations.push(
              `refused: ${assumptions.count} open assumptions > assumptionBudget ${runtime.config.assumptionBudget}; resolve: ${assumptions.open
                .slice(0, 8)
                .map((d) => d.id)
                .join(", ")}`,
            );
          }
          const allowed = violations.length === 0;
          recordMetric(runtime.db, {
            name: "guardrail_call",
            value: allowed ? 1 : 0,
            meta: { files: size.files, reason: input.reason },
            task_id: deps.task_id,
            session_id: deps.session_id,
          });
          if (!allowed) {
            recordMetric(runtime.db, {
              name: "guardrail_refusal",
              value: 1,
              meta: { files: size.files, violations },
              task_id: deps.task_id,
              session_id: deps.session_id,
            });
          }
          const message = allowed
            ? `allowed: ${size.files} file(s), ${assumptions.count} open assumption(s)`
            : violations.join(" | ");
          return {
            content: `intend_edit: ${message}\n${JSON.stringify({ allowed, violations, message })}`,
            metadata: { allowed, violations },
          };
        }),
    },
  ];
}

export async function registerTools(
  runtime: MortinRuntime,
  register: (callback: (editor: MortinToolEditor) => void) => Promise<Registration>,
): Promise<Registration> {
  return register((editor) => {
    for (const tool of mortinTools(runtime)) editor.add(tool);
  });
}
