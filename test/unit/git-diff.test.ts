import assert from "node:assert/strict";
import { test } from "node:test";
import {
  hunkIntersects,
  isCommentLine,
  mapOldLine,
  parseDiffHunks,
} from "../../src/core/git.ts";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 export function alpha() {
-  return 1;
+  // add one
+  return 2;
 }
@@ -10,0 +12,2 @@
+// inserted
+// comment
`;

test("parseDiffHunks reads old/new ranges and changed lines", () => {
  const hunks = parseDiffHunks(PATCH);
  assert.equal(hunks.length, 2);
  assert.deepEqual(hunks[0], {
    old_start: 1,
    old_count: 3,
    new_start: 1,
    new_count: 4,
    added: ["  // add one", "  return 2;"],
    removed: ["  return 1;"],
  });
  assert.deepEqual(hunks[1], {
    old_start: 10,
    old_count: 0,
    new_start: 12,
    new_count: 2,
    added: ["// inserted", "// comment"],
    removed: [],
  });
});

test("comment detection is language-agnostic and conservative", () => {
  for (const line of ["// x", "  # x", "-- sql", "/* x", " * x", "<!-- x", "\t// x"]) {
    assert.equal(isCommentLine(line), true, line);
  }
  for (const line of ["const x = 1; // trailing", "x = 1", "return '#';"]) {
    assert.equal(isCommentLine(line), false, line);
  }
});

test("hunks intersect on the old-file side, which is what the drawer anchors", () => {
  const hunks = parseDiffHunks(PATCH);
  assert.equal(hunkIntersects(hunks[0]!, 2, 2), true);
  assert.equal(hunkIntersects(hunks[0]!, 4, 6), false, "the hunk ends at old line 3");
  // Insertion after old line 10 is inside an anchor that spans lines 10-11.
  assert.equal(hunkIntersects(hunks[1]!, 10, 11), true);
  assert.equal(hunkIntersects(hunks[1]!, 9, 10), false);
  assert.equal(hunkIntersects(hunks[1]!, 11, 14), false);
});

test("mapOldLine translates around insertions and deletions", () => {
  const hunks = parseDiffHunks(PATCH);
  assert.equal(mapOldLine(hunks, 1), 1);
  assert.equal(mapOldLine(hunks, 4), 5, "one line added inside the first hunk");
  assert.equal(mapOldLine(hunks, 10), 11, "shifted by the first hunk; the insertion is after it");
  assert.equal(mapOldLine(hunks, 11), 14, "two lines inserted between old lines 10 and 11");

  const deletion = parseDiffHunks("@@ -3,2 +2,0 @@\n-a\n-b\n");
  assert.equal(mapOldLine(deletion, 2), 2);
  assert.equal(mapOldLine(deletion, 5), 3, "two deleted lines shift later anchors up");
});
