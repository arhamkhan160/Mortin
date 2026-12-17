import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Regenerates the six benchmark fixtures from the current (correct) sources.
 * The bug is a single byte-exact replacement per fixture; `setup.patch` applies
 * it, `fix.patch` reverts it (used only by the rehearsal driver).
 *
 * Run: node scripts/make-bench-fixtures.ts
 */

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

interface Spec {
  id: string;
  file: string;
  find: string;
  replace: string;
  prompt: string;
  rootCause: string;
  test: string;
}

const SPECS: Spec[] = [
  {
    id: "crlf-fingerprint",
    file: "src/core/fingerprint.ts",
    find: '  return text.replace(/\\r\\n/g, "\\n");',
    replace: "  return text;",
    prompt:
      "Fingerprints differ between a CRLF checkout and an LF checkout even when the code is identical. Make hashing line-ending independent without normalizing anything else.",
    rootCause:
      "normalizeLineEndings returns the text unchanged, so CRLF and LF bytes hash to different fingerprints",
    test: `import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintLines } from "../../../src/core/fingerprint.ts";

test("CRLF and LF bytes fingerprint the same", () => {
  assert.equal(
    fingerprintLines(["const a = 1;\\r\\nconst b = 2;"]),
    fingerprintLines(["const a = 1;\\nconst b = 2;"]),
  );
});
`,
  },
  {
    id: "nested-anchor",
    file: "src/core/anchor.ts",
    find: "        if (opened && depth === 0) return li;",
    replace: "        if (opened && depth <= 1) return li;",
    prompt:
      "A function with a nested block gets an anchor that ends at the nested closing brace, so editing a later line goes undetected. Fix the block scanner.",
    rootCause:
      "braceBlockEnd returns at depth 1 as well as depth 0, so a nested closing brace ends the symbol range early",
    test: `import assert from "node:assert/strict";
import { test } from "node:test";
import { symbolRangeAtLine } from "../../../src/core/anchor.ts";

test("a nested block ends at the outer closing brace", () => {
  const lines = [
    "export function outer() {",
    "  if (ready) {",
    "    run();",
    "  }",
    "}",
  ];
  assert.deepEqual(symbolRangeAtLine(lines, 1), { start: 1, end: 5 });
});
`,
  },
  {
    id: "structural-cap",
    file: "src/capture/structural.ts",
    find: "  const max = Math.max(0, input.maxFacts ?? 2);",
    replace: "  const max = Number.POSITIVE_INFINITY;",
    prompt:
      "Reading a file with many definitions floods the chest with auto facts and crowds out real claims. Restore the per-file cap.",
    rootCause:
      "extractStructuralFacts ignores maxFacts, so every definition line becomes an auto drawer instead of at most two",
    test: `import assert from "node:assert/strict";
import { test } from "node:test";
import { extractStructuralFacts } from "../../../src/capture/structural.ts";

test("at most two facts per file by default", () => {
  const lines = [
    "export function one() {}",
    "export function two() {}",
    "export function three() {}",
  ];
  const facts = extractStructuralFacts({ file: "src/x.ts", lines });
  assert.equal(facts.length, 2);
});
`,
  },
  {
    id: "token-ceil",
    file: "src/inject/budget.ts",
    find: "  return Math.ceil(text.length / 4);",
    replace: "  return Math.floor(text.length / 4);",
    prompt:
      "A short injection is undercounted and the chest sometimes exceeds the token budget. Restore the documented token approximation.",
    rootCause:
      "tokenEstimate floors chars/4 instead of rounding up, so short fragments are undercounted",
    test: `import assert from "node:assert/strict";
import { test } from "node:test";
import { tokenEstimate } from "../../../src/inject/budget.ts";

test("the token estimate rounds up", () => {
  assert.equal(tokenEstimate("12345"), 2);
});
`,
  },
  {
    id: "rank-recency",
    file: "src/inject/rank.ts",
    find: "  return (d.updated_at - min) / (max - min);",
    replace: "  return 0;",
    prompt:
      "When two drawers are otherwise equal, the older one is injected first and the newest conclusion is dropped by the budget. Fix the recency term.",
    rootCause:
      "recency returns 0 for every drawer, so updated_at no longer breaks ties and ids decide the order",
    test: `import assert from "node:assert/strict";
import { test } from "node:test";
import { rankDrawers } from "../../../src/inject/rank.ts";
import type { Drawer } from "../../../src/core/drawers.ts";

function drawer(id: string, updated_at: number): Drawer {
  return {
    id,
    task_id: null,
    kind: "fact",
    claim: "a claim",
    file: "src/a.ts",
    symbol: null,
    line_start: 1,
    line_end: 1,
    fingerprint: "0000000000000000",
    commit_hash: null,
    status: "verified",
    source: "model",
    confidence: 0.5,
    created_at: 1,
    updated_at,
  };
}

test("the newer drawer ranks first when all else is equal", () => {
  const older = drawer("d-0001", 1_000);
  const newer = drawer("d-0002", 2_000);
  const ranked = rankDrawers([older, newer], { files: new Set(), symbols: new Set() });
  assert.equal(ranked[0]?.id, "d-0002");
});
`,
  },
  {
    id: "patch-dedupe",
    file: "src/guard/patch-size.ts",
    find:
      "  const unique = new Set(files.map((f) => f.trim()).filter((f) => f.length > 0));",
    replace: "  const unique = files.map((f) => f.trim()).filter((f) => f.length > 0);",
    prompt:
      "The patch-size guard refuses a one-file change because the same path was listed twice. Deduplicate before counting.",
    rootCause:
      "checkPatchSize counts the raw list instead of a Set, so duplicate paths are counted twice",
    test: `import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPatchSize } from "../../../src/guard/patch-size.ts";

test("duplicate paths count once", () => {
  assert.equal(checkPatchSize(["src/a.ts", "src/a.ts"], 1).allowed, true);
});
`,
  },
];

function git(cwd: string, args: readonly string[]) {
  const result = spawnSync("git", ["-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    timeout: 60_000,
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout ?? "";
}

function replaceOnce(text: string, find: string, replacement: string, id: string): string {
  const count = text.split(find).length - 1;
  if (count !== 1) throw new Error(`${id}: expected exactly one match, found ${count}`);
  return text.replace(find, replacement);
}

async function main(): Promise<void> {
  const temp = await mkdtemp(path.join(os.tmpdir(), "mortin-fixtures-"));
  try {
    for (const spec of SPECS) {
      const repo = path.join(temp, spec.id);
      await mkdir(path.dirname(path.join(repo, spec.file)), { recursive: true });
      const correct = await readFile(path.join(ROOT, spec.file), "utf8");
      await writeFile(path.join(repo, spec.file), correct, "utf8");

      git(repo, ["init", "-q"]);
      git(repo, ["config", "user.email", "fixtures@mortin.local"]);
      git(repo, ["config", "user.name", "Mortin Fixtures"]);
      git(repo, ["config", "commit.gpgsign", "false"]);
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "correct"]);

      const buggy = replaceOnce(correct, spec.find, spec.replace, spec.id);
      await writeFile(path.join(repo, spec.file), buggy, "utf8");
      const setupPatch = git(repo, ["diff"]);
      git(repo, ["add", "-A"]);
      git(repo, ["commit", "-qm", "bug"]);

      await writeFile(path.join(repo, spec.file), correct, "utf8");
      const fixPatch = git(repo, ["diff"]);

      const out = path.join(ROOT, "bench", "fixtures", spec.id);
      await mkdir(out, { recursive: true });
      const fixture = {
        id: spec.id,
        prompt: spec.prompt,
        setup: `bench/fixtures/${spec.id}/setup.patch`,
        verify: `node --test bench/fixtures/${spec.id}/verify.test.ts`,
        verify_test: `bench/fixtures/${spec.id}/verify.test.ts`,
        expected_root_cause: spec.rootCause,
        expected_files: [spec.file],
      };
      await writeFile(path.join(out, "fixture.json"), `${JSON.stringify(fixture, null, 2)}\n`, "utf8");
      await writeFile(path.join(out, "setup.patch"), setupPatch, "utf8");
      await writeFile(path.join(out, "fix.patch"), fixPatch, "utf8");
      await writeFile(path.join(out, "verify.test.ts"), spec.test, "utf8");
      console.log(`wrote bench/fixtures/${spec.id} (setup ${setupPatch.split("\n").length - 1} lines)`);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`fixtures: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
