import assert from "node:assert/strict";
import { test } from "node:test";
import { provideTempDir } from "../helpers.ts";
import { analyse, parseTranscript } from "../../bench/replay/run.ts";

let n = 0;
function call(name: string, input: Record<string, unknown>, result: string): string[] {
  const id = `t${n++}`;
  return [
    JSON.stringify({ type: "assistant", cwd: "/repo", message: { content: [{ type: "tool_use", id, name, input }] } }),
    JSON.stringify({ type: "user", cwd: "/repo", message: { content: [{ type: "tool_result", tool_use_id: id, content: result }] } }),
  ];
}
const compact = (summary: string) => JSON.stringify({ type: "user", isCompactSummary: true, message: { content: summary } });
const body = "x".repeat(400); // 100 tokens

test("replay: re-read in context, after an edit, after a write command, and after compaction", async (t) => {
  const dir = await provideTempDir(t);
  const lines = [
    ...call("Read", { file_path: "/repo/a.ts" }, body),
    ...call("Read", { file_path: "/repo/a.ts", offset: 5, limit: 10 }, body), // covered, same window: redundant
    ...call("Edit", { file_path: "/repo/a.ts" }, "ok"),
    ...call("Read", { file_path: "/repo/a.ts" }, body), // after edit: not redundant
    ...call("Bash", { command: "cat b.ts" }, body),
    ...call("Bash", { command: "npm install x" }, "ok"), // unknown writes: forget everything
    ...call("Bash", { command: "cat b.ts" }, body), // not redundant
    compact("We looked at a.ts and fixed it."),
    ...call("Bash", { command: "sed -n '1,5p' b.ts" }, body), // lost to compaction, b.ts in chest
    ...call("Read", { file_path: "/repo/c.ts" }, body), // first read
    JSON.stringify({ type: "assistant", isSidechain: true, message: { content: [{ type: "tool_use", id: "s", name: "Read", input: { file_path: "/repo/c.ts" } }] } }),
  ];
  const parsed = parseTranscript(lines.join("\n"));
  const s = await analyse(parsed.events, parsed.toolTokens, dir.dir);
  assert.equal(s.reads, 7);
  assert.equal(s.redundantInWindow, 100);
  assert.equal(s.redundantAcrossCompact, 100);
  assert.equal(s.chestCovered, 100);
  assert.equal(s.compactions, 1);
  assert.ok(s.chestTokens > 0);
  assert.equal(s.filesBeforeCompact, 2);
  assert.equal(s.hostSummaryMentions, 1, "host summary names a.ts only");
  assert.equal(s.mortinSummaryMentions, 2);
});
