import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { provideOrdersRepo, ORDERS_TS } from "../helpers.ts";
import { runHook } from "../../src/hosts/hook.ts";
import { createMcpServer } from "../../src/hosts/mcp.ts";

type Client = Map<string, string>;

const SECTION: Record<string, string> = {
  "verified:": "verified",
  "verified (new or changed):": "verified",
  "assumed (needs verification):": "assumed",
  "dead ends (do not retry):": "dead_end",
  "no longer valid (call verify before trusting):": "invalid",
};

/**
 * What the model has been told, rebuilt from the text alone: a full chest
 * replaces the view, a delta patches it. Throws on a repeated injection.
 */
function apply(client: Client, context: string | null): void {
  if (!context) return;
  const full = context.startsWith("<chest>");
  if (full) client.clear();
  let section = "";
  for (const line of context.split("\n")) {
    if (SECTION[line]) {
      section = SECTION[line]!;
      continue;
    }
    const m = /^- \[(d-\d+)\]/.exec(line);
    if (!m || !section) continue;
    const id = m[1]!;
    if (section === "invalid") {
      assert.ok(client.has(id), `invalidated ${id} was never shown`);
      client.delete(id);
      continue;
    }
    if (!full) assert.notEqual(client.get(id), section, `${id} injected twice as ${section}`);
    client.set(id, section);
  }
}

test("C5 delta chest: deltas sum to the full chest, nothing injected twice, resync after compact", async (t) => {
  const repo = await provideOrdersRepo(t);
  const root = repo.dir;
  const sid = "c5-session";
  const hook = async (event: string, extra: Record<string, unknown> = {}) =>
    (await runHook({ host: "claude", event, payload: { session_id: sid, cwd: root, ...extra }, root })).context;
  const client: Client = new Map();

  apply(client, await hook("SessionStart", { source: "startup" }));
  const mcp = await createMcpServer({ root, host: "claude" });
  try {
  const call = (name: string, args: Record<string, unknown>) =>
    mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) as Promise<any>;

  const r1 = await call("mortin_remember", {
    claim: "listOrders keeps only PAID orders",
    file: "src/orders.ts",
    line_start: 1,
    line_end: 3,
    status: "verified",
  });
  assert.equal(r1.result.isError, false, r1.result.content[0].text);
  await call("mortin_remember", { claim: "refund window is 30 days", file: "src/orders.ts", line_start: 4, line_end: 4 });

  const d1 = await hook("UserPromptSubmit", { prompt: "go" });
  assert.match(d1 ?? "", /<chest-delta>/);
  apply(client, d1);
  assert.equal(client.size, 2);

  assert.equal(await hook("UserPromptSubmit", { prompt: "again" }), null, "no change, no injection");

  // The code under drawer 2 changes: the next delta withdraws or re-states it.
  await writeFile(repo.path("src", "orders.ts"), ORDERS_TS.replace("30", "14"), "utf8");
  const d2 = await hook("UserPromptSubmit", { prompt: "after edit" });
  assert.ok(d2, "an edit under a shown drawer must produce a delta");
  apply(client, d2);

  await call("mortin_dead_end", { attempt: "sorting by date first", why_failed: "filter runs before sort" });
  apply(client, await hook("UserPromptSubmit", { prompt: "dead end" }));

  // Property: the view built from deltas equals a fresh full chest.
  const fromDeltas = new Map(client);
  const full = await hook("SessionStart", { source: "resume" });
  apply(client, full);
  assert.deepEqual([...fromDeltas].sort(), [...client].sort());

  // Compaction drops what the host showed; the next prompt resends the full chest.
  await hook("PreCompact", { trigger: "auto" });
  const after = await hook("UserPromptSubmit", { prompt: "after compact" });
  assert.match(after ?? "", /^<chest>/);
  } finally {
    mcp.close();
  }
});
