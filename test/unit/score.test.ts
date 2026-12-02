import assert from "node:assert/strict";
import { test } from "node:test";
import { overlapScore, rootCauseMatches, ROOT_CAUSE_THRESHOLD, tokenize } from "../../bench/score.ts";

test("tokenize drops stopwords, punctuation and short tokens", () => {
  assert.deepEqual(tokenize("The cache is NOT invalidated when the file changes!"), [
    "cache",
    "not",
    "invalidated",
    "file",
    "changes",
  ]);
});

test("overlapScore measures distinctive expected tokens found in the text", () => {
  assert.equal(overlapScore("", "a stale fingerprint"), 0);
  assert.equal(overlapScore("the fingerprint is stale", "fingerprint stale"), 1);
  assert.equal(overlapScore("the fingerprint is stale", "fingerprint cache stale"), 2 / 3);
});

test("rootCauseMatches uses the documented threshold", () => {
  const expected = "stat cache skips hashing file changes";
  assert.equal(ROOT_CAUSE_THRESHOLD, 0.5);
  assert.equal(rootCauseMatches("the stat cache skips hashing", expected), true);
  assert.equal(rootCauseMatches("unrelated work on the renderer", expected), false);
});
