import assert from "node:assert/strict";
import { test } from "node:test";
import { bootstrap, holm, ratioOfSums, rng, wilcoxon } from "../../bench/stats.ts";

test("rng is deterministic per seed", () => {
  const a = rng(7);
  const b = rng(7);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
});

test("bootstrap: constant data gives a zero-width interval; CI brackets the estimate", () => {
  const flat = bootstrap([2, 2, 2, 2], (s) => s.reduce((x, y) => x + y, 0) / s.length);
  assert.deepEqual(flat, { estimate: 2, lo: 2, hi: 2 });
  const data = Array.from({ length: 40 }, (_, i) => i % 10);
  const mean = bootstrap(data, (s) => s.reduce((x, y) => x + y, 0) / s.length, { seed: 3 });
  assert.equal(mean.estimate, 4.5);
  assert.ok(mean.lo < 4.5 && mean.hi > 4.5 && mean.hi - mean.lo < 2.5);
  assert.deepEqual(mean, bootstrap(data, (s) => s.reduce((x, y) => x + y, 0) / s.length, { seed: 3 }));
});

test("ratioOfSums pools counts across units", () => {
  const units = [{ bad: 1, all: 10 }, { bad: 3, all: 10 }];
  assert.equal(ratioOfSums<(typeof units)[number]>((u) => u.bad, (u) => u.all)(units), 0.2);
});

test("wilcoxon: all-positive shifts are significant, symmetric noise is not", () => {
  // n=10 all positive: exact two-sided p = 0.00195; normal approx is close.
  const shifted = wilcoxon([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(shifted.w, 55);
  assert.ok(shifted.p < 0.01, String(shifted.p));
  assert.ok(wilcoxon([1, -1, 2, -2, 3, -3]).p > 0.9);
  assert.deepEqual(wilcoxon([0, 0]), { n: 0, w: 0, p: 1 });
});

test("holm adjusts in input order and stays monotone", () => {
  assert.deepEqual(holm([0.01, 0.04, 0.03]), [0.03, 0.06, 0.06]);
});
