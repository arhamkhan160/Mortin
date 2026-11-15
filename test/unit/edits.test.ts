import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHunkRanges, parseUnifiedDiff } from "../../src/capture/edits.ts";

test("parseHunkRanges reads new-file ranges from unified diff headers", () => {
  const patch = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 111..222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -10,2 +10,3 @@ function alpha() {",
    " context",
    "+added",
    " context",
    "@@ -40 +41 @@",
    "-old",
    "+new",
    "@@ -90,3 +91,0 @@",
    "-gone",
    "-gone",
    "-gone",
  ].join("\n");
  assert.deepEqual(parseHunkRanges(patch), [
    { start: 10, end: 12 },
    { start: 41, end: 41 },
    { start: 91, end: 91 },
  ]);
});

test("parseHunkRanges anchors a pure deletion at the surrounding line", () => {
  assert.deepEqual(parseHunkRanges("@@ -1,2 +0,0 @@\n-a\n-b"), [{ start: 1, end: 1 }]);
  assert.deepEqual(parseHunkRanges("@@ -5,0 +6,0 @@"), [{ start: 6, end: 6 }]);
  assert.deepEqual(parseHunkRanges("no hunks here"), []);
  assert.deepEqual(parseHunkRanges("@@ -x +y @@"), []);
});

test("parseUnifiedDiff returns one record per file with counts and forward-slash paths", () => {
  const diff = [
    "diff --git a/src/alpha.ts b/src/alpha.ts",
    "--- a/src/alpha.ts",
    "+++ b/src/alpha.ts",
    "@@ -1,2 +1,3 @@",
    " export function alpha() {",
    "-  return 1;",
    "+  const one = 1;",
    "+  return one;",
    " }",
    "diff --git a/src/beta.ts b/src/beta.ts",
    "--- /dev/null",
    "+++ b/src/beta.ts",
    "@@ -0,0 +1,2 @@",
    "+export const beta = 1;",
    "+export const gamma = 2;",
    "diff --git a/src/gone.ts b/src/gone.ts",
    "--- a/src/gone.ts",
    "+++ /dev/null",
    "@@ -1 +0,0 @@",
    "-export const gone = 1;",
  ].join("\n");

  const files = parseUnifiedDiff(diff);
  assert.equal(files.length, 2, "deleted files have no new side and are not anchored");
  const alpha = files[0]!;
  assert.equal(alpha.file, "src/alpha.ts");
  assert.equal(alpha.status, "modified");
  assert.equal(alpha.additions, 2);
  assert.equal(alpha.deletions, 1);
  assert.match(alpha.patch, /^--- a\/src\/alpha.ts/);
  assert.match(alpha.patch, /\+  return one;/);

  const beta = files[1]!;
  assert.equal(beta.file, "src/beta.ts");
  assert.equal(beta.additions, 2);
  assert.equal(beta.deletions, 0);
});

test("parseUnifiedDiff normalizes CRLF and backslash paths", () => {
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src\\a.ts",
    "@@ -1 +1 @@",
    "-const a = 1;",
    "+const a = 2;",
  ].join("\r\n");
  const files = parseUnifiedDiff(diff);
  assert.equal(files.length, 1);
  assert.equal(files[0]!.file, "src/a.ts");
  assert.equal(files[0]!.additions, 1);
  assert.equal(files[0]!.deletions, 1);
});

test("parseUnifiedDiff ignores text before the first file header", () => {
  assert.deepEqual(parseUnifiedDiff("warning: something\n"), []);
});
