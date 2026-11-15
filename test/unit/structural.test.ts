import assert from "node:assert/strict";
import { test } from "node:test";
import { extractStructuralFacts } from "../../src/capture/structural.ts";

const readResult = [
  "import { db } from './db';",
  "",
  "export function listOrders() {",
  "  return db.query('orders');",
  "}",
  "",
  "export class OrderService {",
  "  list() {",
  "    return [];",
  "  }",
  "}",
  "",
  "const LIMIT = 20;",
];

test("definition-shaped lines become at most two facts per file", () => {
  const facts = extractStructuralFacts({ file: "src/orders.ts", lines: readResult });
  assert.equal(facts.length, 2);
  assert.deepEqual(
    facts.map((f) => [f.symbol, f.line_start, f.line_end]),
    [
      ["listOrders", 3, 3],
      ["OrderService", 7, 7],
    ],
  );
  assert.equal(facts[0]!.claim, "listOrders is defined at src/orders.ts:3");
});

test("facts honour the read offset", () => {
  const facts = extractStructuralFacts({
    file: "src/orders.ts",
    lines: readResult.slice(2),
    offset: 3,
    maxFacts: 1,
  });
  assert.deepEqual(facts, [
    {
      claim: "listOrders is defined at src/orders.ts:3",
      file: "src/orders.ts",
      symbol: "listOrders",
      line_start: 3,
      line_end: 3,
    },
  ]);
});

test("duplicate (file, symbol) pairs are not emitted twice", () => {
  const duplicated = [...readResult, "export const LIMIT = 30;"];
  const facts = extractStructuralFacts({ file: "src/orders.ts", lines: duplicated, maxFacts: 10 });
  assert.equal(facts.filter((f) => f.symbol === "LIMIT").length, 1);
});

test("existing facts for the same file and symbol are skipped", () => {
  const facts = extractStructuralFacts({
    file: "src/orders.ts",
    lines: readResult,
    maxFacts: 10,
    existing: [{ file: "src/orders.ts", symbol: "listOrders" }],
  });
  assert.deepEqual(
    facts.map((f) => f.symbol),
    ["OrderService", "LIMIT"],
  );
  // The same symbol in another file is a different fact.
  const otherFile = extractStructuralFacts({
    file: "src/other.ts",
    lines: readResult,
    maxFacts: 1,
    existing: [{ file: "src/orders.ts", symbol: "listOrders" }],
  });
  assert.equal(otherFile[0]!.symbol, "listOrders");
  assert.equal(otherFile[0]!.claim, "listOrders is defined at src/other.ts:3");
});

test("maxFacts=0 disables structural capture", () => {
  assert.deepEqual(extractStructuralFacts({ file: "a.ts", lines: readResult, maxFacts: 0 }), []);
});
