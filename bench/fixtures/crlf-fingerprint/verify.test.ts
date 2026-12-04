import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintLines } from "../../../src/core/fingerprint.ts";

test("CRLF and LF bytes fingerprint the same", () => {
  assert.equal(
    fingerprintLines(["const a = 1;\r\nconst b = 2;"]),
    fingerprintLines(["const a = 1;\nconst b = 2;"]),
  );
});
