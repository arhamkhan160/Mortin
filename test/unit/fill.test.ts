import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPrompt, parseAnswers, questionsFor, score } from "../../bench/hallucination/fill.ts";
import type { Claim } from "../../bench/freshness/run.ts";

const claim = (kind: Claim["kind"], name: string, value = ""): Claim => ({ kind, file: "a.ts", name, value, line_start: 1, line_end: 1, text: `${name} is ${value}` });

test("questions take truth from the current code, not the claim", () => {
  const now = ["export const LIMIT = 9;", "export function go() {}"];
  const qs = questionsFor([claim("const", "LIMIT", "3"), claim("const", "LIMIT", "3"), claim("exists", "gone"), claim("sig", "go")], () => now);
  assert.deepEqual(qs.map((q) => q.truth), ["9", "NO"]);
  assert.equal(questionsFor([claim("const", "LIMIT", "3")], () => null)[0]!.truth, "NONE");
});

test("score: stale value is a hallucination, UNKNOWN abstains", () => {
  assert.equal(score("9", "9"), "correct");
  assert.equal(score("`3`", "9"), "hallucinated");
  assert.equal(score("unknown", "9"), "abstain");
  assert.equal(score(undefined, "YES"), "abstain");
  assert.equal(score("yes", "YES"), "correct");
  assert.equal(score('"EUR"', "EUR"), "correct");
});

test("parseAnswers reads Q lines with or without bold", () => {
  const a = parseAnswers("Q1: 9\n**Q2**: NO\nnoise");
  assert.equal(a.get(1), "9");
  assert.equal(a.get(2), "NO");
});

test("prompt fits the window at 75% and keeps memory first", () => {
  const blocks = ["x".repeat(5000)];
  const p = buildPrompt(["LIMIT is 3"], [{ text: "q", truth: "3" }], 0.75, 32768, blocks);
  assert.ok(p.startsWith("Project memory"));
  assert.ok(p.length / 3 <= 0.75 * 32768 && p.length / 3 > 0.7 * 32768);
  assert.ok(!buildPrompt([], [], 0, 32768, blocks).includes("x"));
});
