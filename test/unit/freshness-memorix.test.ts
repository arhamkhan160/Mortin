import assert from "node:assert/strict";
import { test } from "node:test";
import { provideTempDir, initGitRepo, commitAll, git } from "../helpers.ts";
import { runWindow } from "../../bench/freshness/run.ts";
import { memorixArm, memorixInstalled, evaluateCodeRefFreshness } from "../../bench/freshness/memorix.ts";
import { agentmemoryArm, agentmemoryInstalled } from "../../bench/freshness/agentmemory.ts";

test("memorix freshness rule mirrors evaluateCodeRefFreshness", () => {
  const ref = { observationId: 1, fileId: "f", symbolId: "s", capturedFileHash: "a", capturedSymbolHash: "x" };
  assert.equal(evaluateCodeRefFreshness(ref, undefined, undefined), "stale");
  assert.equal(evaluateCodeRefFreshness(ref, { contentHash: "b" }, undefined), "stale");
  assert.equal(evaluateCodeRefFreshness(ref, { contentHash: "b" }, { contentHash: "x" }), "current");
  assert.equal(evaluateCodeRefFreshness(ref, { contentHash: "a" }, { contentHash: "y" }), "suspect");
  const fileOnly = { ...ref, symbolId: null, capturedSymbolHash: null };
  assert.equal(evaluateCodeRefFreshness(fileOnly, { contentHash: "b" }, undefined), "suspect");
});

test("memorix arm runs memorix for real and withholds a changed constant", { skip: !memorixInstalled() && "memorix not installed" }, async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("src/a.ts", "export const LIMIT = 3;\nexport function keep(a) {\n  return a;\n}\n");
  initGitRepo(dir.dir);
  git(dir.dir, ["remote", "add", "origin", "https://example.invalid/t/fresh.git"]);
  const start = git(dir.dir, ["rev-parse", "HEAD"]).stdout.trim();
  await dir.write("src/a.ts", "export const LIMIT = 9;\nexport function keep(a) {\n  return a;\n}\n");
  const s1 = commitAll(dir.dir, "change");
  const result = await runWindow(dir.dir, dir.dir, start, [s1], 50, (scratch) => [memorixArm(scratch)]);
  assert.ok(result);
  const m = result.arms["memorix"]!;
  t.diagnostic(JSON.stringify({ tally: m, diag: result.diagnostics }));
  assert.equal(m.served_false, 0, "the stale LIMIT claims are flagged");
  assert.ok(m.served_true + m.withheld_true > 0);
});

test("agentmemory arm runs agentmemory for real and serves the changed constant", { skip: !agentmemoryInstalled() && "agentmemory not installed" }, async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("src/a.ts", "export const LIMIT = 3;\nexport function keep(a) {\n  return a;\n}\n");
  initGitRepo(dir.dir);
  const start = git(dir.dir, ["rev-parse", "HEAD"]).stdout.trim();
  await dir.write("src/a.ts", "export const LIMIT = 9;\nexport function keep(a) {\n  return a;\n}\n");
  const s1 = commitAll(dir.dir, "change");
  const result = await runWindow(dir.dir, dir.dir, start, [s1], 50, (scratch) => [agentmemoryArm(scratch)]);
  const m = result!.arms["agentmemory"]!;
  t.diagnostic(JSON.stringify(m));
  assert.ok(m.served_false > 0, "no freshness check, so the stale LIMIT claim is served");
});
