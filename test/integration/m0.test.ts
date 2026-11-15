import assert from "node:assert/strict";
import { test } from "node:test";
import { git, initGitRepo, provideTempDir, runCli, type TempDir } from "../helpers.ts";

const ORDERS = `const query: Array<{ status: string }> = [];

export function listOrders() {
  return query.filter((o) => o.status === "PAID");
}

export function other() {
  return 1;
}
`;

const PAYMENT = `export function verifyPayment(id: string) {
  return id.toUpperCase();
}
`;

async function remember(
  dir: TempDir,
  args: { file: string; claim: string; symbol?: string; status?: string; start?: number; end?: number },
) {
  const cli = ["remember", "--root", dir.dir, "--file", args.file, "--claim", args.claim, "--json"];
  if (args.symbol) cli.push("--symbol", args.symbol);
  if (args.status) cli.push("--status", args.status);
  if (args.start !== undefined) cli.push("--start", String(args.start));
  if (args.end !== undefined) cli.push("--end", String(args.end));
  const result = runCli(cli);
  assert.equal(result.status, 0, `remember failed: ${result.stderr}`);
  return result.json;
}

function recall(dir: TempDir, args: string[]) {
  const result = runCli(["recall", "--root", dir.dir, ...args, "--json"]);
  assert.equal(result.status, 0, `recall failed: ${result.stderr}`);
  return result.json.drawers as Array<{
    id: string;
    claim: string;
    status: string;
    file: string;
    line_start: number;
    line_end: number;
  }>;
}

test("a drawer written in one process is readable from a new process", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  initGitRepo(dir.dir);

  const written = await remember(dir, {
    file: "orders.ts",
    claim: "listOrders filters status == PAID",
    symbol: "listOrders",
    status: "verified",
  });
  assert.equal(written.id, "d-0001");
  assert.equal(written.status, "verified");

  const hits = recall(dir, ["--file", "orders.ts"]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.id, "d-0001");
  assert.equal(hits[0]!.status, "verified");
  assert.equal(hits[0]!.line_start, 3);
  assert.equal(hits[0]!.line_end, 5);
});

test("an edit marks the anchored drawer stale and leaves unrelated drawers untouched", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  await dir.write("payment.ts", PAYMENT);
  initGitRepo(dir.dir);

  await remember(dir, {
    file: "orders.ts",
    claim: "listOrders filters status == PAID",
    symbol: "listOrders",
    status: "verified",
  });
  await remember(dir, {
    file: "payment.ts",
    claim: "verifyPayment upper-cases the id",
    symbol: "verifyPayment",
    status: "verified",
  });

  await dir.write(
    "orders.ts",
    ORDERS.replace('o.status === "PAID"', 'o.status === "PAYMENT_VERIFIED"'),
  );

  const orders = recall(dir, ["--file", "orders.ts"]);
  assert.equal(orders[0]!.status, "stale");

  const payment = recall(dir, ["--file", "payment.ts"]);
  assert.equal(payment[0]!.status, "verified");
  assert.equal(payment[0]!.line_start, 1);
});

test("moving a function without changing its body re-anchors and keeps verified", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  initGitRepo(dir.dir);

  const before = await remember(dir, {
    file: "orders.ts",
    claim: "listOrders filters status == PAID",
    symbol: "listOrders",
    status: "verified",
  });
  assert.equal(before.line_start, 3);

  const moved = `const query: Array<{ status: string }> = [];

export function other() {
  return 1;
}

export function listOrders() {
  return query.filter((o) => o.status === "PAID");
}
`;
  await dir.write("orders.ts", moved);

  const hits = recall(dir, ["--file", "orders.ts"]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.status, "verified");
  assert.equal(hits[0]!.line_start, 7);
  assert.equal(hits[0]!.line_end, 9);
});

test("deleting the anchored file resolves to stale and does not throw", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  initGitRepo(dir.dir);
  await remember(dir, {
    file: "orders.ts",
    claim: "listOrders filters status == PAID",
    symbol: "listOrders",
    status: "verified",
  });
  await dir.remove("orders.ts");

  const hits = recall(dir, ["--file", "orders.ts"]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.status, "stale");
});

test("the commit hash at write time is recorded for `why`", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  initGitRepo(dir.dir);
  const head = git(dir.dir, ["rev-parse", "HEAD"]).stdout.trim();
  await remember(dir, {
    file: "orders.ts",
    claim: "listOrders filters status == PAID",
    symbol: "listOrders",
    status: "verified",
  });

  const why = runCli(["why", "d-0001", "--root", dir.dir, "--json"]);
  assert.equal(why.status, 0, why.stderr);
  assert.equal(why.json.drawer.commit_hash, head);
  assert.equal(why.json.versions.length, 1);
  assert.equal(why.json.versions[0].why, "created");
});

test("hedged claims, missing dead-end reasons and out-of-range anchors are rejected", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  initGitRepo(dir.dir);

  const hedged = runCli([
    "remember",
    "--root",
    dir.dir,
    "--file",
    "orders.ts",
    "--claim",
    "listOrders probably filters PAID",
    "--json",
  ]);
  assert.equal(hedged.status, 1);
  assert.match(hedged.stderr, /hedged language/);

  const noReason = runCli([
    "dead-end",
    "--root",
    dir.dir,
    "--attempt",
    "adding a second query in the controller",
    "--json",
  ]);
  assert.equal(noReason.status, 1);
  assert.match(noReason.stderr, /why-failed/);

  const outOfRange = runCli([
    "remember",
    "--root",
    dir.dir,
    "--file",
    "orders.ts",
    "--claim",
    "this range does not exist",
    "--start",
    "50",
    "--end",
    "60",
    "--json",
  ]);
  assert.equal(outOfRange.status, 1);
  assert.match(outOfRange.stderr, /outside/);
});

test("a dead end without files is stored as a task-anchored drawer and survives recall", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  initGitRepo(dir.dir);

  const dead = runCli([
    "dead-end",
    "--root",
    dir.dir,
    "--attempt",
    "adding a second query in designer.controller.ts did not help",
    "--why-failed",
    "the dashboard still filtered on PAID downstream",
    "--json",
  ]);
  assert.equal(dead.status, 0, dead.stderr);
  assert.equal(dead.json.file, "(task)");

  const hits = recall(dir, ["--query", "second query"]);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.status, "assumed");
});

test("`verify` appends a new version for a model drawer", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("orders.ts", ORDERS);
  initGitRepo(dir.dir);
  await remember(dir, {
    file: "orders.ts",
    claim: "listOrders filters status == PAID",
    symbol: "listOrders",
    status: "verified",
  });

  const verified = runCli([
    "verify",
    "d-0001",
    "--root",
    dir.dir,
    "--note",
    "checked against current source",
    "--json",
  ]);
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(verified.json.previous_status, "verified");
  assert.equal(verified.json.new_status, "verified");
  assert.equal(verified.json.version, 2);

  const why = runCli(["why", "d-0001", "--root", dir.dir, "--json"]);
  assert.deepEqual(
    why.json.versions.map((v: { version: number; why: string }) => [v.version, v.why]),
    [
      [1, "created"],
      [2, "checked against current source"],
    ],
  );
});
