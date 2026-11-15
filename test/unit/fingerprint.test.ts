import assert from "node:assert/strict";
import { test } from "node:test";
import {
  assertRange,
  fingerprintLines,
  fingerprintRange,
  normalizeLineEndings,
  sha16,
  splitLines,
} from "../../src/core/fingerprint.ts";

test("CRLF and LF produce the same fingerprint", () => {
  const lf = ["function a() {", "  return 1;", "}"].join("\n");
  const crlf = lf.replace(/\n/g, "\r\n");
  assert.equal(fingerprintLines(splitLines(crlf)), fingerprintLines(splitLines(lf)));
  assert.equal(normalizeLineEndings("a\r\nb"), "a\nb");
});

test("fingerprint is stable and 16 hex characters", () => {
  const fp = sha16("hello");
  assert.match(fp, /^[0-9a-f]{16}$/);
  assert.equal(fp, sha16("hello"));
});

test("fingerprint is sensitive to any non-line-ending change", () => {
  const a = fingerprintLines(["const x = 1;"]);
  assert.notEqual(a, fingerprintLines(["const x = 2;"]));
  assert.notEqual(a, fingerprintLines([" const x = 1;"]));
  assert.notEqual(a, fingerprintLines(["const x = 1; // note"]));
});

test("range hashing is 1-based and inclusive", () => {
  const lines = ["one", "two", "three", "four"];
  assert.equal(fingerprintRange(lines, 2, 3), fingerprintLines(["two", "three"]));
  assert.equal(fingerprintRange(lines, 1, 1), fingerprintLines(["one"]));
});

test("out-of-range anchoring throws instead of hashing something else", () => {
  assert.throws(() => assertRange(0, 1, 3));
  assert.throws(() => assertRange(2, 1, 3));
  assert.throws(() => assertRange(1, 4, 3));
  assert.doesNotThrow(() => assertRange(1, 3, 3));
});

test("a trailing newline does not create a phantom line", () => {
  assert.deepEqual(splitLines("a\nb\n"), ["a", "b"]);
  assert.deepEqual(splitLines("a\nb"), ["a", "b"]);
  assert.deepEqual(splitLines("a\r\nb\r\n"), ["a", "b"]);
});
