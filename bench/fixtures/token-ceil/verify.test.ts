import assert from "node:assert/strict";
import { test } from "node:test";
import { tokenEstimate } from "../../../src/inject/budget.ts";

test("the token estimate rounds up", () => {
  assert.equal(tokenEstimate("12345"), 2);
});
