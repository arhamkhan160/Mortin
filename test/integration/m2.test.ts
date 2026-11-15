import assert from "node:assert/strict";
import { test } from "node:test";
import { getDrawer, type Drawer } from "../../src/core/drawers.ts";
import { renderSummary } from "../../src/compaction/summary.ts";
import { installMortin } from "../../src/plugin/install.ts";
import { FakeHost } from "../plugin-host.ts";
import { initGitRepo, provideTempDir } from "../helpers.ts";
import { writeFile } from "node:fs/promises";

test("M2 three compactions sweep every access row and keep verified drawers injectable", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("src/alpha.ts", "export function alpha(input: number) {\n  return input + 1;\n}\n");
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  const session = "ses_m2_compaction";
  await host.firePrompt(session, "fix the widget route for the dashboard");
  await host.fireContext(host.contextEvent(session));

  const readCode = host.currentTools().get("read_code");
  const remember = host.currentTools().get("remember");
  assert.ok(readCode);
  assert.ok(remember);
  await readCode.execute({ file: "src/alpha.ts" }, { sessionID: session });
  await readCode.execute({ file: "src/alpha.ts" }, { sessionID: session });

  const remembered = await remember.execute(
    {
      claim: "alpha adds one to its argument",
      file: "src/alpha.ts",
      line_start: 1,
      line_end: 2,
      kind: "fact",
      status: "verified",
    },
    { sessionID: session },
  );
  const rememberedId = remembered.metadata?.id as string;
  assert.match(rememberedId, /^d-\d+$/);

  await writeFile(
    dir.path("src/alpha.ts"),
    "export function alpha(input: number) {\n  const bumped = input + 1;\n  return bumped;\n}\n",
  );
  host.diff = [
    {
      file: "src/alpha.ts",
      patch: "@@ -1,3 +1,4 @@\n export function alpha(input: number) {\n+  const bumped = input + 1;\n-  return input + 1;\n+  return bumped;\n }",
      status: "modified",
      additions: 2,
      deletions: 1,
    },
  ];
  await host.fireContext(host.contextEvent(session));

  const db = installed.runtime.db;
  const before = db.all<Drawer>("SELECT * FROM drawer WHERE task_id = ? ORDER BY id", session);
  const stableBefore = before
    .filter((d) => d.status === "verified" || d.status === "assumed")
    .map((d) => ({ id: d.id, claim: d.claim, status: d.status, fingerprint: d.fingerprint, line_start: d.line_start, line_end: d.line_end }));

  for (let round = 1; round <= 3; round++) {
    const event = await host.fireCompaction(session);
    const summary = event.result?.summary;
    assert.ok(summary, `round ${round} sets a summary`);
    assert.equal(summary, renderSummary(db, session, installed.runtime.config), "render is deterministic");
    assert.ok(!summary!.includes(session), "no session id in the summary");
    assert.match(summary!, /## Counts/);

    const unswept = db.all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM access WHERE task_id = ? AND swept = 0",
      session,
    );
    assert.equal(Number(unswept[0]?.n), 0, `round ${round} leaves no unswept rows`);
    const total = db.all<{ n: number }>("SELECT COUNT(*) AS n FROM access WHERE task_id = ?", session);
    const swept = db.all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM access WHERE task_id = ? AND swept = 1",
      session,
    );
    assert.equal(Number(swept[0]?.n), Number(total[0]?.n), `round ${round} sweeps every row`);
  }

  const after = db.all<Drawer>("SELECT * FROM drawer WHERE task_id = ? ORDER BY id", session);
  for (const snapshot of stableBefore) {
    const row = after.find((d) => d.id === snapshot.id);
    assert.ok(row, `${snapshot.id} still exists`);
    assert.deepEqual(
      { claim: row!.claim, status: row!.status, fingerprint: row!.fingerprint, line_start: row!.line_start, line_end: row!.line_end },
      { claim: snapshot.claim, status: snapshot.status, fingerprint: snapshot.fingerprint, line_start: snapshot.line_start, line_end: snapshot.line_end },
      `${snapshot.id} is unchanged by compaction`,
    );
  }

  const chest = await installed.runtime.buildChest(session);
  assert.ok(chest.text);
  assert.match(chest.text!, new RegExp(`\\[${rememberedId}\\]`), "remembered drawer is still injected");
  const still = getDrawer(db, rememberedId);
  assert.equal(still?.status, "verified");
  assert.equal(still?.claim, "alpha adds one to its argument");

  // Every summary line is backed by a drawer claim or an access row (§11).
  const summary = (await host.fireCompaction(session)).result!.summary;
  const claims = new Set(after.map((d) => d.claim));
  const paths = new Set(
    db.all<{ path: string }>("SELECT DISTINCT path FROM access WHERE task_id = ?", session).map((r) => r.path),
  );
  for (const line of summary.split("\n")) {
    if (!line.startsWith("- ")) continue;
    const body = line.slice(2);
    const traceable =
      [...claims].some((claim) => body.startsWith(claim)) ||
      [...paths].some((path) => body.startsWith(path));
    assert.ok(traceable, `untraceable summary line: ${line}`);
  }

  await installed.cleanup();
});
