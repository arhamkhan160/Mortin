import type {
  MortinCompactionEvent,
  MortinContextEvent,
  MortinHost,
  MortinPromptEvent,
  Registration,
} from "./host.ts";
import type { MortinRuntime } from "./runtime.ts";
import { sweepAccess } from "../compaction/sweep.ts";
import { renderSummary } from "../compaction/summary.ts";
import { recordMetric } from "../meter/record.ts";
import { tokenEstimate } from "../inject/budget.ts";

const CHEST_RE = /<chest>[\s\S]*?<\/chest>/;
const DRAWER_ID_RE = /\[(d-\d+)\]/g;

function systemText(event: MortinContextEvent): string {
  return event.system
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

/**
 * §13.3 Option B: the plugin owns the read tools, so removing the native ones
 * makes capture structural. Tool removal is per request; the tool registry is
 * untouched, which is what makes plugin removal restore native tools cleanly.
 */
export async function handleContext(runtime: MortinRuntime, event: MortinContextEvent): Promise<void> {
  if (runtime.config.capture.ownReadTools) {
    delete event.tools["read"];
    delete event.tools["grep"];
  }

  const existing = systemText(event);
  if (CHEST_RE.test(existing)) {
    // Never add a second block for the same model call (§10.3).
    return;
  }
  const excludeIds = new Set<string>();
  for (const match of existing.matchAll(DRAWER_ID_RE)) {
    if (match[1]) excludeIds.add(match[1]);
  }

  try {
    const result = await runtime.buildChest(event.sessionID, excludeIds);
    if (result.text) event.system.push({ type: "text", text: result.text });
  } catch (err) {
    runtime.warnOnce(
      "injection",
      `injection skipped: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function handlePrompt(runtime: MortinRuntime, event: MortinPromptEvent): Promise<void> {
  const text = typeof event.prompt?.text === "string" ? event.prompt.text : "";
  runtime.ensureTask(event.sessionID, text);
}

/**
 * §11: sweep the unswept access rows first, then replace the composer's summary
 * with a deterministic render. If rendering fails the hook leaves `result`
 * unset so the host can fall back to its own summary instead of failing.
 */
export async function handleCompaction(
  runtime: MortinRuntime,
  event: MortinCompactionEvent,
): Promise<void> {
  const task = runtime.ensureTask(event.sessionID);
  let swept: Awaited<ReturnType<typeof sweepAccess>> | null = null;
  try {
    if (runtime.config.capture.sweepOnCompaction) {
      swept = await sweepAccess({
        db: runtime.db,
        root: runtime.root,
        config: runtime.config,
        task_id: task.id,
        session_id: task.id,
      });
    }
  } catch (err) {
    runtime.warnOnce(
      "sweep",
      `compaction sweep skipped: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  try {
    const summary = renderSummary(runtime.db, task.id, runtime.config);
    event.result = { summary };
    recordMetric(runtime.db, {
      name: "compaction_tokens",
      value: tokenEstimate(summary),
      task_id: task.id,
      session_id: task.id,
    });
    recordMetric(runtime.db, { name: "compactions", value: 1, task_id: task.id, session_id: task.id });
    if (swept) {
      recordMetric(runtime.db, {
        name: "sweep_rows",
        value: swept.rows,
        meta: { files: swept.files, created: swept.created, updated: swept.updated, skipped: swept.skipped },
        task_id: task.id,
        session_id: task.id,
      });
    }
  } catch (err) {
    runtime.warnOnce(
      "compaction",
      `compaction summary skipped: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function installHooks(
  runtime: MortinRuntime,
  host: MortinHost,
): Promise<Registration[]> {
  const context = await host.contextHook((event) => handleContext(runtime, event));
  const prompt = await host.promptHook((event) => handlePrompt(runtime, event));
  const compaction = await host.compactionHook((event) => handleCompaction(runtime, event));
  return [context, prompt, compaction];
}
