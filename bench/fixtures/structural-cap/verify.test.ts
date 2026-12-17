import assert from "node:assert/strict";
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
