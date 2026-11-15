import assert from "node:assert/strict";
import test from "node:test";
import { writeFile } from "node:fs/promises";
import { insertDrawer } from "../../src/core/drawers.ts";
import { fingerprintRange } from "../../src/core/fingerprint.ts";
import { installMortin } from "../../src/plugin/install.ts";
import { FakeHost } from "../plugin-host.ts";
import { initGitRepo, provideTempDir } from "../helpers.ts";

const FILES = [
  "src/alpha.ts",
  "src/beta.ts",
  "src/gamma.ts",
  "src/delta.ts",
  "src/epsilon.ts",
  "src/zeta.ts",
];

const SOURCES: Record<string, string> = {
  "src/alpha.ts": "export function alpha(input: number) {\n  return input + 1;\n}\n",
  "src/beta.ts": "export class Beta {\n  value = 2;\n}\n",
  "src/gamma.ts": "export interface Gamma {\n  id: string;\n}\n",
  "src/delta.ts": "export const delta = 4;\n",
  "src/epsilon.ts": "export type Epsilon = string;\n",
  "src/zeta.ts": "export async function zeta() {\n  return 6;\n}\n",
};

test("M1 zero-remember session fills the chest from owned read tools", async (t) => {
  const tmp = await provideTempDir(t);
  for (const file of FILES) await tmp.write(file, SOURCES[file]!);
  initGitRepo(tmp.dir);

  const host = new FakeHost(tmp.dir);
  const installed = await installMortin(host);
  assert.ok(installed, "plugin installs");
  const session = "ses_zero_remember";
  await host.firePrompt(session, "fix the missing widget in the dashboard");

  let lastChest = "";
  const contextCalls = 20;
  for (let turn = 0; turn < contextCalls; turn++) {
    const event = host.contextEvent(session);
    await host.fireContext(event);
    assert.equal(
      (event.system.map((p) => p.text).join("\n").match(/<chest>/g) ?? []).length,
      1,
      "exactly one chest per model call",
    );
    assert.ok(!("read" in event.tools), "native read is removed for the request");
    assert.ok(!("grep" in event.tools), "native grep is removed for the request");
    assert.ok("read_code" in event.tools, "read_code is available");
    assert.ok("search_code" in event.tools, "search_code is available");

    const readCode = host.currentTools().get("read_code");
    assert.ok(readCode);
    const file = FILES[turn % FILES.length]!;
    const result = await readCode.execute({ file }, { sessionID: session });
    assert.match(result.content, /^1: /);
    assert.match(result.content, /"file":"src\//);
    lastChest = event.system.map((p) => p.text).join("\n");
  }

  const finalEvent = host.contextEvent(session);
  await host.fireContext(finalEvent);
  lastChest = finalEvent.system.map((p) => p.text).join("\n");

  const db = installed.runtime.db;
  const accesses = db.all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM access WHERE task_id = ? AND action = 'read'",
    session,
  );
  assert.equal(Number(accesses[0]?.n), contextCalls, "one access row per read_code call");

  const facts = db.all<{ claim: string; source: string }>(
    "SELECT claim, source FROM drawer WHERE task_id = ? AND source = 'auto' AND symbol IS NOT NULL",
    session,
  );
  assert.ok(facts.length >= 5, `expected >= 5 structural facts, got ${facts.length}`);

  const model = db.all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM drawer WHERE task_id = ? AND source = 'model'",
    session,
  );
  assert.equal(Number(model[0]?.n), 0, "zero remember calls, zero model drawers");

  assert.match(lastChest, /read this task \(do not re-read unless the fingerprint changed\):/);
  for (const file of ["src/alpha.ts", "src/beta.ts", "src/gamma.ts"]) {
    assert.ok(lastChest.includes(file), `read block mentions ${file}`);
  }

  const tokenMetrics = db.all<{ value: number }>(
    "SELECT value FROM metric WHERE name = 'injection_tokens'",
  );
  assert.equal(tokenMetrics.length, contextCalls + 1, "one injection metric per model call");
  for (const metric of tokenMetrics) assert.ok(metric.value <= 1200, "within budgetTokens");
  const autoMetrics = db.all<{ value: number }>(
    "SELECT value FROM metric WHERE name = 'injection_auto_facts'",
  );
  for (const metric of autoMetrics) assert.ok(metric.value <= 200, "within autoFactBudget");
  const drops = db.all<{ value: number }>(
    "SELECT value FROM metric WHERE name = 'injection_dropped_count'",
  );
  assert.equal(drops.length, contextCalls + 1, "dropped count logged every call");

  // Build twice from the same vault state: the bytes must be identical (§10).
  const first = await installed.runtime.buildChest(session);
  const second = await installed.runtime.buildChest(session);
  assert.equal(first.text, second.text, "deterministic injection");

  await installed.cleanup();
  const restored = host.currentTools();
  assert.ok(restored.has("read"), "native read restored after plugin removal");
  assert.ok(restored.has("grep"), "native grep restored after plugin removal");
  assert.ok(restored.has("edit"), "native edit untouched");
  assert.ok(!restored.has("read_code"), "owned read tool removed with the plugin");
});

test("M1 edit anchors are one auto drawer per file per task, updated in place", async (t) => {
  const tmp = await provideTempDir(t);
  await tmp.write("src/alpha.ts", SOURCES["src/alpha.ts"]!);
  initGitRepo(tmp.dir);

  const host = new FakeHost(tmp.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  const session = "ses_edits";
  await host.firePrompt(session, "edit alpha carefully");

  await host.fireContext(host.contextEvent(session)); // baseline
  assert.equal(host.diffCalls, 1);

  await writeFile(tmp.path("src/alpha.ts"), "export function alpha(input: number) {\n  return input + 2;\n}\n");
  host.diff = [
    {
      file: "src/alpha.ts",
      patch: "@@ -1,3 +1,3 @@\n export function alpha(input: number) {\n-  return input + 1;\n+  return input + 2;\n }",
      status: "modified",
      additions: 1,
      deletions: 1,
    },
  ];
  await host.fireContext(host.contextEvent(session));

  const db = installed.runtime.db;
  let edits = db.all<{ id: string; claim: string; line_start: number; line_end: number }>(
    "SELECT id, claim, line_start, line_end FROM drawer WHERE task_id = ? AND source = 'auto' AND symbol IS NULL",
    session,
  );
  assert.equal(edits.length, 1, "one edit anchor per file per task");
  assert.match(edits[0]!.claim, /was modified during this task$/);
  const firstId = edits[0]!.id;

  await writeFile(
    tmp.path("src/alpha.ts"),
    "export function alpha(input: number) {\n  const bumped = input + 2;\n  return bumped;\n}\n",
  );
  host.diff = [
    {
      file: "src/alpha.ts",
      patch: "@@ -1,3 +1,4 @@\n export function alpha(input: number) {\n+  const bumped = input + 2;\n-  return input + 2;\n+  return bumped;\n }",
      status: "modified",
      additions: 2,
      deletions: 1,
    },
  ];
  await host.fireContext(host.contextEvent(session));

  edits = db.all<{ id: string; claim: string; line_start: number; line_end: number }>(
    "SELECT id, claim, line_start, line_end FROM drawer WHERE task_id = ? AND source = 'auto' AND symbol IS NULL",
    session,
  );
  assert.equal(edits.length, 1, "later edits update, never duplicate");
  assert.equal(edits[0]!.id, firstId);
  assert.equal(edits[0]!.line_end, 4);

  const editAccess = db.all<{ n: number }>(
    "SELECT COUNT(*) AS n FROM access WHERE task_id = ? AND action = 'edit'",
    session,
  );
  assert.equal(Number(editAccess[0]?.n), 2, "each detected edit writes an access row");

  await installed.cleanup();
});

test("M1 inflated vault stays inside budget and logs drops", async (t) => {
  const tmp = await provideTempDir(t);
  await tmp.write("src/alpha.ts", SOURCES["src/alpha.ts"]!);
  initGitRepo(tmp.dir);

  const host = new FakeHost(tmp.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  const session = "ses_inflated";
  await host.firePrompt(session, "inflated vault budget test");

  await host.fireContext(host.contextEvent(session));
  const readCode = host.currentTools().get("read_code");
  assert.ok(readCode);
  await readCode.execute({ file: "src/alpha.ts" }, { sessionID: session });

  for (let i = 0; i < 500; i++) {
    insertDrawer(installed.runtime.db, {
      task_id: session,
      kind: "fact",
      claim: `rule ${i}: alpha adds one to its argument in case ${i}`,
      file: "src/alpha.ts",
      symbol: null,
      line_start: 1,
      line_end: 2,
      fingerprint: fingerprintRange(
        ["export function alpha(input: number) {", "  return input + 1;"],
        1,
        2,
      ),
      status: "verified",
      source: "model",
    });
  }

  const event = host.contextEvent(session);
  await host.fireContext(event);
  const text = event.system.map((p) => p.text).join("\n");
  assert.equal((text.match(/<chest>/g) ?? []).length, 1);

  const tokens = installed.runtime.db.all<{ value: number }>(
    "SELECT value FROM metric WHERE name = 'injection_tokens' ORDER BY id DESC LIMIT 1",
  );
  assert.ok(Number(tokens[0]!.value) <= 1200, `injection within budget, got ${tokens[0]!.value}`);
  const dropped = installed.runtime.db.all<{ value: number }>(
    "SELECT value FROM metric WHERE name = 'injection_dropped_count' ORDER BY id DESC LIMIT 1",
  );
  assert.ok(Number(dropped[0]!.value) > 0, "dropped drawers are logged");

  await installed.cleanup();
});
