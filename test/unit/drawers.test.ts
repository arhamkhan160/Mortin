import assert from "node:assert/strict";
import { test } from "node:test";
import { provideTempDir } from "../helpers.ts";
import { insertDrawer, getDrawer, listVersions, queryDrawers, findContradictions, statusCounts, validateClaim, appendVersion, type NewDrawer } from "../../src/core/drawers.ts";
import { openVault } from "../../src/core/db.ts";

const base = {
  kind: "fact" as const,
  claim: "listOrders filters status == PAID",
  file: "src/orders.ts",
  symbol: "listOrders",
  line_start: 10,
  line_end: 14,
  fingerprint: "0123456789abcdef",
  status: "verified" as const,
  source: "model" as const,
};

test("hedged claims are rejected", async (t) => {
  const dir = await provideTempDir(t);
  for (const word of ["maybe", "probably", "seems", "might"]) {
    const errors = validateClaim(`listOrders ${word} filters PAID`);
    assert.equal(errors.length, 1, word);
    assert.match(errors[0]!, new RegExp(word));
  }
  assert.deepEqual(validateClaim("listOrders filters status == PAID"), []);
  assert.deepEqual(validateClaim(""), ["claim must be a non-empty sentence"]);
  assert.match(validateClaim(`x ${"a".repeat(200)}`)[0]!, /cap is 160/);
  await dir.cleanup();
});

test("drawer ids are sequential and stable", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  try {
    const a = insertDrawer(vault.db, base);
    const b = insertDrawer(vault.db, { ...base, claim: "other claim", line_start: 20, line_end: 21 });
    assert.equal(a.id, "d-0001");
    assert.equal(b.id, "d-0002");
    assert.equal(getDrawer(vault.db, "d-0001")?.claim, base.claim);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("model drawers get version 1; auto drawers do not", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  try {
    const model = insertDrawer(vault.db, { ...base, why: "traced from the route handler" });
    const auto = insertDrawer(vault.db, {
      ...base,
      source: "auto",
      kind: "fact",
      claim: "listOrders is defined at src/orders.ts:10",
      why: undefined,
    });
    const versions = listVersions(vault.db, model.id);
    assert.equal(versions.length, 1);
    assert.equal(versions[0]!.version, 1);
    assert.equal(versions[0]!.why, "traced from the route handler");
    assert.equal(listVersions(vault.db, auto.id).length, 0);

    appendVersion(vault.db, model, "re-derived from current code");
    assert.deepEqual(
      listVersions(vault.db, model.id).map((v) => v.version),
      [1, 2],
    );
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("contradictions are flagged per anchor, not per file", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  try {
    insertDrawer(vault.db, base);
    const sameFileElsewhere = findContradictions(vault.db, {
      file: base.file,
      line_start: 30,
      line_end: 40,
      claim: "different",
    });
    assert.equal(sameFileElsewhere.length, 0);
    const overlapping = findContradictions(vault.db, {
      ...base,
      line_start: 12,
      line_end: 16,
      claim: "listOrders filters status == SHIPPED",
    });
    assert.equal(overlapping.length, 1);
    const sameClaim = findContradictions(vault.db, {
      file: base.file,
      line_start: 10,
      line_end: 14,
      claim: base.claim,
    });
    assert.equal(sameClaim.length, 0);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("a deleted drawer id is never reused", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  try {
    insertDrawer(vault.db, base);
    insertDrawer(vault.db, { ...base, claim: "second claim", line_start: 20, line_end: 21 });
    vault.db.tx(() => {
      vault.db.run("DELETE FROM drawer_version WHERE drawer_id = 'd-0002'");
      vault.db.run("DELETE FROM drawer WHERE id = 'd-0002'");
    });
    const third = insertDrawer(vault.db, { ...base, claim: "third claim", line_start: 30, line_end: 31 });
    assert.equal(third.id, "d-0003");
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});

test("filters and counts agree with inserted rows", async (t) => {
  const dir = await provideTempDir(t);
  const vault = await openVault(dir.path("vault.db"), { backend: "node:sqlite" });
  try {
    insertDrawer(vault.db, base);
    insertDrawer(vault.db, {
      ...base,
      kind: "hypothesis",
      status: "assumed",
      claim: "payment sets PAYMENT_VERIFIED",
      file: "src/payment.ts",
      symbol: "verifyPayment",
      line_start: 88,
      line_end: 95,
    });
    insertDrawer(vault.db, {
      ...base,
      source: "auto",
      claim: "verifyPayment is defined at src/payment.ts:88",
      file: "src/payment.ts",
      symbol: "verifyPayment",
      line_start: 88,
      line_end: 88,
    });

    assert.equal(queryDrawers(vault.db, { file: base.file }).length, 1);
    assert.equal(queryDrawers(vault.db, { kind: "hypothesis" }).length, 1);
    assert.equal(queryDrawers(vault.db, { query: "PAYMENT_VERIFIED" }).length, 1);

    const counts = statusCounts(vault.db);
    assert.equal(counts.total, 3);
    assert.equal(counts.verified, 2);
    assert.equal(counts.assumed, 1);
    assert.equal(counts.auto, 1);
    assert.equal(counts.model, 2);
  } finally {
    vault.db.close();
    await dir.cleanup();
  }
});
