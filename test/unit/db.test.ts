import assert from "node:assert/strict";
import { test } from "node:test";
import { provideTempDir } from "../helpers.ts";
import { migrate, openDb, openVault, SCHEMA_SQL } from "../../src/core/db.ts";
import { getDrawer, insertDrawer } from "../../src/core/drawers.ts";

const drawer = {
  kind: "fact" as const,
  claim: "listOrders filters PAID",
  file: "orders.ts",
  line_start: 1,
  line_end: 1,
  fingerprint: "aaaaaaaaaaaaaaaa",
  status: "verified" as const,
  source: "model" as const,
};

test("the selected sqlite backend persists across close and reopen", async (t) => {
  const dir = await provideTempDir(t);
  const file = dir.path("vault.db");
  const expected = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined" ? "bun:sqlite" : "node:sqlite";
  const first = await openVault(file);
  assert.equal(first.backend, expected);
  insertDrawer(first.db, drawer);
  first.db.close();

  const second = await openVault(file);
  try {
    assert.equal(second.backend, expected);
    assert.equal(getDrawer(second.db, "d-0001")?.claim, drawer.claim);
  } finally {
    second.db.close();
  }
});

test("sql.js fallback persists through an atomic rewrite", async (t) => {
  const dir = await provideTempDir(t);
  const file = dir.path("vault.db");
  const first = await openVault(file, { backend: "sql.js" });
  assert.equal(first.backend, "sql.js");
  insertDrawer(first.db, drawer);
  first.db.close();

  const second = await openVault(file, { backend: "sql.js" });
  try {
    assert.equal(getDrawer(second.db, "d-0001")?.claim, drawer.claim);
    assert.equal(second.db.all<{ n: number }>("SELECT COUNT(*) AS n FROM drawer")[0]!.n, 1);
  } finally {
    second.db.close();
  }
});

test("no table stores file contents", () => {
  const forbidden = new Set([
    "content",
    "contents",
    "text",
    "body",
    "code",
    "blob",
    "source_code",
    "file_content",
  ]);
  const columns = [...SCHEMA_SQL.matchAll(/^\s{2}([a-z_]+)\s+(?:TEXT|INTEGER|REAL|BLOB)/gm)].map(
    (match) => match[1]!,
  );
  assert.ok(columns.length > 20, "the schema was parsed");
  assert.deepEqual(
    columns.filter((column) => forbidden.has(column)),
    [],
    "drawers store claims, pointers and fingerprints, never source",
  );
});

test("migrate is idempotent and creates the full schema on both backends", async (t) => {
  const dir = await provideTempDir(t);
  for (const backend of ["node:sqlite", "sql.js"] as const) {
    const db = await openDb(dir.path(`${backend.replace(":", "-")}.db`), { backend });
    try {
      migrate(db);
      migrate(db);
      const tables = db
        .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .map((r) => r.name);
      for (const expected of ["access", "drawer", "drawer_version", "edge", "metric", "task"]) {
        assert.ok(tables.includes(expected), `${backend}: missing ${expected}`);
      }
      assert.ok(SCHEMA_SQL.includes("CREATE TABLE IF NOT EXISTS drawer"));
    } finally {
      db.close();
    }
  }
});

test("a forced unknown backend fails loudly instead of silently degrading", async (t) => {
  const dir = await provideTempDir(t);
  await assert.rejects(
    openVault(dir.path("vault.db"), { backend: "magic" as never }),
    /unknown storage backend/,
  );
});
