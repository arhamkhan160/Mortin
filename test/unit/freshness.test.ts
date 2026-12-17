process.env.MORTIN_BENCH_SKIP_COMPETITORS = "1";
process.env.MORTIN_BENCH_NO_RSS = "1";
import assert from "node:assert/strict";
import { test } from "node:test";
import { provideTempDir, initGitRepo, commitAll, git } from "../helpers.ts";
import { claimHolds, claimsFromFile, defaultArms, runWindow, summarise } from "../../bench/freshness/run.ts";

const V1 = [
  "export const MAX_RETRIES = 3;",
  "export function fetchOrder(id) {",
  "  return db.get(id);",
  "}",
  "export function cancelOrder(id) {",
  "  return db.del(id);",
  "}",
  "",
].join("\n");

test("claims: signature, existence and constant claims are generated and re-checked", () => {
  const lines = V1.split("\n");
  const claims = claimsFromFile("src/orders.ts", lines);
  assert.deepEqual(
    claims.map((c) => `${c.kind}:${c.name}`).sort(),
    ["const:MAX_RETRIES", "exists:MAX_RETRIES", "exists:cancelOrder", "exists:fetchOrder", "sig:MAX_RETRIES", "sig:cancelOrder", "sig:fetchOrder"],
  );
  const changed = V1.replace("= 3", "= 5").replace("fetchOrder(id)", "fetchOrder(id, opts)").split("\n");
  const verdict = Object.fromEntries(claims.map((c) => [`${c.kind}:${c.name}`, claimHolds(c, changed)]));
  assert.equal(verdict["const:MAX_RETRIES"], false);
  assert.equal(verdict["sig:fetchOrder"], false);
  assert.equal(verdict["exists:fetchOrder"], true);
  assert.equal(verdict["sig:cancelOrder"], true);
  assert.equal(claimHolds(claims[0]!, null), false, "a deleted file holds nothing");
});

// Sanity arm from the pre-registration: no verification must serve more false claims.
test("window replay: notes serve stale claims, mortin-full withholds them and keeps moved ones", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("src/orders.ts", V1);
  initGitRepo(dir.dir);
  const start = git(dir.dir, ["rev-parse", "HEAD"]).stdout.trim();
  await dir.write("src/orders.ts", `// header\n// more\n${V1}`); // lines move, claims stay true
  const s1 = commitAll(dir.dir, "shift");
  await dir.write("src/orders.ts", `// header\n// more\n${V1.replace("= 3", "= 5").replace("cancelOrder", "voidOrder")}`);
  const s2 = commitAll(dir.dir, "change");

  const result = await runWindow(dir.dir, dir.dir, start, [s1, s2], 100, defaultArms);
  assert.ok(result);
  const notes = result.arms["notes"]!;
  const mortin = result.arms["mortin-full"]!;
  assert.equal(notes.served_false, 4, "const, sig, exists of cancelOrder... served after the change");
  assert.ok(mortin.served_false < notes.served_false, JSON.stringify(result.arms));
  assert.ok(mortin.served_true >= notes.served_true * 0.7, JSON.stringify(result.arms));
  const [full] = summarise([result]).filter((s) => s.arm === "mortin-full");
  assert.ok(full!.stale_serve_rate.estimate < 0.1, JSON.stringify(full));
});
