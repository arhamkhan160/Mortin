import assert from "node:assert/strict";
import { test } from "node:test";
import {
  candidateRanges,
  findDefinitions,
  findSymbolRange,
  symbolExists,
  symbolRangeAtLine,
} from "../../src/core/anchor.ts";

const TS = [
  "import x from 'y'",
  "",
  "export function outer(a: string) {",
  "  const notABrace = \"}\";",
  "  if (a) {",
  "    return a;",
  "  }",
  "  return notABrace;",
  "}",
  "",
  "export class Widget {",
  "  render() {",
  "    return 1;",
  "  }",
  "}",
  "",
  "export const answer = 42;",
];

test("definition regex finds functions, classes, consts and interfaces", () => {
  const defs = findDefinitions([
    "export function a() {}",
    "async function b() {}",
    "export default class C {}",
    "interface D { x: 1 }",
    "type E = string;",
    "export const f = () => 1;",
    "let g = 1;",
    "export enum H { A }",
    "  def python_fn(self):",
    "fn rust_fn() {}",
    "func go_fn() {}",
  ]);
  assert.deepEqual(
    defs.map((d) => d.symbol),
    ["a", "b", "C", "D", "E", "f", "g", "H", "python_fn", "rust_fn", "go_fn"],
  );
});

test("brace ranges ignore braces inside strings", () => {
  const range = findSymbolRange(TS, "outer");
  assert.deepEqual(range, { start: 3, end: 9 });
});

test("nested blocks close at the right brace", () => {
  const lines = [
    "function a() {",
    "  if (x) {",
    "    return { y: 1 };",
    "  }",
    "  return 0;",
    "}",
    "function b() {",
    "  return 2;",
    "}",
  ];
  assert.deepEqual(symbolRangeAtLine(lines, 1), { start: 1, end: 6 });
  assert.deepEqual(symbolRangeAtLine(lines, 7), { start: 7, end: 9 });
});

test("a single-line definition stays a single line", () => {
  assert.deepEqual(findSymbolRange(TS, "answer"), { start: 17, end: 17 });
});

test("an unbalanced block never anchors the whole file", () => {
  const lines = ["function broken() {", "  return 1;"];
  assert.deepEqual(symbolRangeAtLine(lines, 1), { start: 1, end: 1 });
});

test("indentation-delimited bodies are supported", () => {
  const py = [
    "import os",
    "",
    "def load(path):",
    "    with open(path) as f:",
    "        return f.read()",
    "",
    "def other():",
    "    return 1",
  ];
  assert.deepEqual(findSymbolRange(py, "load"), { start: 3, end: 5 });
  assert.deepEqual(findSymbolRange(py, "other"), { start: 7, end: 8 });
});

test("re-anchor candidates preserve the anchor width", () => {
  const lines = [
    "const untouched = 1;",
    "",
    "export function moved() {",
    "  return 1;",
    "}",
    "const other = 2;",
  ];
  assert.deepEqual(candidateRanges(lines, "moved", 3), [{ start: 3, end: 5 }]);
  assert.deepEqual(candidateRanges(lines, "moved", 1), [{ start: 3, end: 3 }]);
  assert.equal(candidateRanges(lines, "missing", 3).length, 0);
});

test("finding a definition line that is not one returns null", () => {
  assert.equal(symbolRangeAtLine(TS, 1), null);
  assert.equal(symbolExists(TS, "outer"), true);
  assert.equal(symbolExists(TS, "nope"), false);
});
