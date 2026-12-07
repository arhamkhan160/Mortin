process.env.MORTIN_BENCH_NO_RSS = "1";
import assert from "node:assert/strict";
import { test } from "node:test";
import { provideTempDir, initGitRepo, commitAll, git } from "../helpers.ts";
import { confirmedBy, pyInstalled } from "../../bench/freshness/bridge.ts";
import { parseBankUpdate } from "../../bench/freshness/cline.ts";
import { renderCost, runWindow, selectArms, type Claim, type WindowResult } from "../../bench/freshness/run.ts";

const claim = (kind: Claim["kind"], name: string, value: string): Claim => ({ kind, file: "a.py", name, value, line_start: 1, line_end: 1, text: "" });

test("confirmedBy reads repo-map and symbol-body text the way claimHolds reads files", () => {
  const map = "a.py:\n⋮\n│LIMIT = 3\n⋮\n│def helper(a, b):\n";
  assert.ok(confirmedBy(claim("sig", "helper", "def helper(a, b):"), map));
  assert.ok(!confirmedBy(claim("sig", "helper", "def helper(a):"), map));
  assert.ok(confirmedBy(claim("const", "LIMIT", "3"), map));
  assert.ok(!confirmedBy(claim("const", "LIMIT", "9"), map));
  assert.ok(confirmedBy(claim("exists", "helper", ""), map));
  assert.ok(!confirmedBy(claim("exists", "help", ""), map), "whole-word match only");
  assert.ok(!confirmedBy(claim("exists", "helper", ""), ""));
});

test("parseBankUpdate keeps only Memory Bank files and strips fences", () => {
  const out = parseBankUpdate("Sure.\n=== activeContext.md ===\n```markdown\n# a\nnew\n```\n=== evil.md ===\nx\n=== progress.md ===\n# p\n");
  assert.deepEqual([...out.keys()], ["activeContext.md", "progress.md"]);
  assert.equal(out.get("activeContext.md"), "# a\nnew\n");
});

test("renderCost reports medians per window and peak RAM over windows", () => {
  const w = (store: number, rss: number): WindowResult => ({
    repo: "r",
    start: "s",
    steps: 2,
    files: 1,
    claims: 1,
    rejected_by_mortin: 0,
    arms: {},
    kinds: {},
    cost: { tool: { store_ms: store, serve_ms: 4000, serves: 2, disk_bytes: 2 * 1024 ** 2 } },
    peak_rss: { tool: rss, "bench-process": 50 * 1024 ** 2 },
    diagnostics: { tool: { context_tokens: 300 } },
  });
  const md = renderCost([w(1000, 100 * 1024 ** 2), w(3000, 300 * 1024 ** 2)]);
  assert.match(md, /\| tool \| 2\.0 s \| 2\.0 s \| 12\.0 s \| 2\.00 MB \| 300 MB \| 150 \|/);
  assert.match(md, /bench-process: peak 50 MB/);
});

test("selectArms rejects unknown arm names", () => {
  assert.throws(() => selectArms(["nope"]), /unknown arm/);
});

test(
  "serena arm runs Serena's find_symbol on the live tree",
  { skip: (process.env.MORTIN_BENCH_TOOLS !== "1" || !pyInstalled("serena")) && "set MORTIN_BENCH_TOOLS=1 (slow: starts a language server)" },
  async (t) => {
    const dir = await provideTempDir(t);
    await dir.write("a.py", "LIMIT = 3\n\ndef helper(a, b):\n    return a + b\n");
    initGitRepo(dir.dir);
    const start = git(dir.dir, ["rev-parse", "HEAD"]).stdout.trim();
    await dir.write("a.py", "LIMIT = 3\n\ndef helper(a):\n    return a\n");
    const s1 = commitAll(dir.dir, "change");
    const make = selectArms(["serena"]);
    const result = await runWindow(dir.dir, dir.dir, start, [s1], 50, make);
    const tally = result!.arms["serena"]!;
    t.diagnostic(JSON.stringify({ tally, cost: result!.cost }));
    assert.equal(tally.served_false, 0, "live lookups never serve the old signature");
    assert.ok(tally.served_true > 0, "the unchanged facts are confirmed");
    assert.ok(result!.cost!["serena"]!.serve_ms > 0);
  },
);


test("mergeWindows joins arms of the same window and drops windows missing from a run", async () => {
  const { mergeWindows } = await import("../../bench/freshness/run.ts");
  const base = { repo: "/x/r", steps: 1, files: 1, claims: 2, rejected_by_mortin: 0, kinds: {} };
  const t = { served_true: 1, served_false: 0, withheld_true: 0, withheld_false: 1 };
  const a: WindowResult[] = [
    { ...base, start: "s1", arms: { a: t }, peak_rss: { "bench-process": 5 } },
    { ...base, start: "s2", arms: { a: t } },
  ];
  const b: WindowResult[] = [{ ...base, repo: "/y/r", start: "s1", arms: { b: t }, peak_rss: { "bench-process": 9 } }];
  const m = mergeWindows([a, b]);
  assert.equal(m.length, 1);
  assert.deepEqual(Object.keys(m[0]!.arms).sort(), ["a", "b"]);
  assert.equal(m[0]!.peak_rss!["bench-process"], 9);
  assert.throws(() => mergeWindows([a, [{ ...b[0]!, claims: 3 }]]), /claim counts differ/);
});

test("confirmedBy does not count a moved definition or a reflowed signature (the cases Serena tripped)", () => {
  const moved = "from app.core.utils import generate_uuid\nid = Column(String, default=generate_uuid)\n";
  assert.ok(!confirmedBy(claim("exists", "generate_uuid", ""), moved), "an import is not a definition");
  const reflowed = "async def get_job_detail(job_id: str, current_user: Any = None) -> JobSchema | None:\n";
  assert.ok(!confirmedBy(claim("sig", "get_job_detail", "async def get_job_detail("), reflowed));
  assert.ok(confirmedBy(claim("sig", "get_job_detail", "async def get_job_detail("), "async def get_job_detail(\n    job_id: str,\n"));
});
