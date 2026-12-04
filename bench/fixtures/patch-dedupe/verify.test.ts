import assert from "node:assert/strict";
import { test } from "node:test";
import { checkPatchSize } from "../../../src/guard/patch-size.ts";

test("duplicate paths count once", () => {
  assert.equal(checkPatchSize(["src/a.ts", "src/a.ts"], 1).allowed, true);
});
