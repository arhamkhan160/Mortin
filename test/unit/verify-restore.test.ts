import assert from "node:assert/strict";
import { test } from "node:test";
import { openVault } from "../../src/core/db.ts";
import { getDrawer } from "../../src/core/drawers.ts";
import { checkDrawer, type DiffCache } from "../../src/core/verify.ts";
import { DEFAULT_CONFIG, mergeConfig } from "../../src/plugin/config.ts";
import { rememberTool } from "../../src/tools/remember.ts";
import { commitAll, provideOrdersRepo, ORDERS_TS } from "../helpers.ts";

async function setup(t: Parameters<typeof provideOrdersRepo>[0]) {
  const dir = await provideOrdersRepo(t);
  commitAll(dir.dir, "init");
  const vault = dir.path(".mortin", "vault.db");
  const { db } = await openVault(vault);
  const deps = { db, root: dir.dir, config: mergeConfig(DEFAULT_CONFIG, { vault }) };
  const remember = async (claim: string, line_start: number, line_end: number) =>
    (await rememberTool(deps, { claim, file: "src/orders.ts", line_start, line_end, status: "verified", task_id: null })).id;
  const check = async (id: string, diffs?: DiffCache) => {
    await checkDrawer(db, dir.dir, getDrawer(db, id)!, undefined, new Map(), undefined, diffs);
    return getDrawer(db, id)!.status;
  };
  return { dir, deps, remember, check, close: () => db.close() };
}

test("a stale drawer comes back as assumed, never verified, once its exact bytes return", async (t) => {
  const { dir, remember, check, close } = await setup(t);
  const id = await remember("listOrders keeps only PAID orders", 1, 3);

  await dir.write("src/orders.ts", ORDERS_TS.replace('"PAID"', '"SHIPPED"'));
  assert.equal(await check(id), "stale");

  await dir.write("src/orders.ts", ORDERS_TS.replace('"PAID"', '"REFUNDED"'));
  assert.equal(await check(id), "stale", "different bytes stay stale");

  await dir.write("src/orders.ts", ORDERS_TS);
  assert.equal(await check(id), "assumed", "identical bytes restore, but only to assumed");
  close();
});

test("drawers in one file share one git diff per pass", async (t) => {
  const { dir, remember, check, close } = await setup(t);
  const a = await remember("listOrders filters orders", 1, 3);
  const b = await remember("listOrders returns a filtered array", 1, 2);

  await dir.write("src/orders.ts", ORDERS_TS.replace('"PAID"', '"SHIPPED"'));
  const diffs: DiffCache = new Map();
  await check(a, diffs);
  await check(b, diffs);
  assert.equal([...diffs.keys()].filter((k) => k.startsWith("diff:")).length, 1);
  close();
});

test("an anchor moved by a committed edit above it survives a second committed edit", async (t) => {
  const { dir, remember, check, close } = await setup(t);
  const id = await remember("REFUND_WINDOW_DAYS is 30", 4, 4);

  await dir.write("src/orders.ts", "// one\n" + ORDERS_TS);
  commitAll(dir.dir, "one");
  assert.equal(await check(id), "verified");
  await dir.write("src/orders.ts", "// one\n// two\n" + ORDERS_TS);
  commitAll(dir.dir, "two");
  assert.equal(await check(id), "verified");
  await dir.write("src/orders.ts", "// one\n// two\n" + ORDERS_TS.replace("30", "45"));
  assert.equal(await check(id), "stale", "a real change to the moved anchor is still caught");
  close();
});

test("a blank line inserted above the anchor does not hide a later real change", async (t) => {
  const { dir, remember, check, close } = await setup(t);
  const id = await remember("REFUND_WINDOW_DAYS is 30", 4, 4);

  await dir.write("src/orders.ts", "\n" + ORDERS_TS);
  assert.equal(await check(id), "verified");
  await dir.write("src/orders.ts", "\n" + ORDERS_TS.replace("30", "45"));
  assert.equal(await check(id), "stale");
  close();
});

test("an exists claim follows its symbol, not its bytes", async (t) => {
  const { dir, check, close, deps } = await setup(t);
  const { id } = await rememberTool(deps, {
    claim: "listOrders is defined in orders.ts",
    file: "src/orders.ts",
    symbol: "listOrders",
    kind: "exists",
    status: "verified",
    task_id: null,
  });

  await dir.write("src/orders.ts", "// moved\n" + ORDERS_TS.replace("(orders)", "(orders, status)"));
  assert.equal(await check(id), "verified", "signature edit: the symbol still exists");
  await dir.write("src/orders.ts", ORDERS_TS.replace("listOrders", "listAllOrders"));
  assert.equal(await check(id), "stale", "renamed away");
  await dir.write("src/orders.ts", ORDERS_TS);
  assert.equal(await check(id), "assumed", "back, but only as assumed");
  close();
});

test("kind=exists needs a symbol", async (t) => {
  const { deps, close } = await setup(t);
  await assert.rejects(
    rememberTool(deps, { claim: "something is defined", file: "src/orders.ts", kind: "exists", task_id: null }),
    /requires symbol/,
  );
  close();
});
