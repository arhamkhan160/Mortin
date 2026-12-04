import assert from "node:assert/strict";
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
