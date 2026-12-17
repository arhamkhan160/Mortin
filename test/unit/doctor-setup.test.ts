import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { provideOrdersRepo, provideTempDir } from "../helpers.ts";
import { openVault } from "../../src/core/db.ts";
import { pickTier, diagnoseHost, runDoctor, type Capabilities } from "../../src/hosts/doctor.ts";
import { applySetup, planSetup, renderDiff, INSTRUCTION_SNIPPET } from "../../src/hosts/setup.ts";
import { runHook } from "../../src/hosts/hook.ts";

const CLI = path.resolve(import.meta.dirname, "..", "..", "src", "cli", "index.ts");
const ALL: Capabilities = { hooks: true, injectContext: true, hideReadTools: true, writableCompaction: true };

// C9: remove any one capability and the tier must drop to at most the level below it.
test("C9 pickTier never reports a tier a missing capability cannot support", () => {
  assert.equal(pickTier(ALL), 3);
  assert.equal(pickTier({ ...ALL, writableCompaction: false }), 2);
  assert.equal(pickTier({ ...ALL, hideReadTools: false }), 1);
  assert.equal(pickTier({ ...ALL, injectContext: false }), 0);
  assert.equal(pickTier({ ...ALL, hooks: false }), 0);
  for (let mask = 0; mask < 16; mask++) {
    const caps: Capabilities = {
      hooks: (mask & 1) !== 0,
      injectContext: (mask & 2) !== 0,
      hideReadTools: (mask & 4) !== 0,
      writableCompaction: (mask & 8) !== 0,
    };
    const tier = pickTier(caps);
    if (!caps.hooks || !caps.injectContext) assert.equal(tier, 0);
    if (!caps.hideReadTools) assert.ok(tier <= 1);
    if (!caps.writableCompaction) assert.ok(tier <= 2);
  }
});

test("C9 doctor: no config is Tier 0; setup gives Tier 1; denied read tools give Tier 2", async (t) => {
  const repo = await provideOrdersRepo(t);
  const vault = await openVault(repo.path(".mortin", "vault.db"));
  try {
    assert.equal(diagnoseHost(repo.dir, vault.db, "claude").tier, 0);
    applySetup(planSetup(repo.dir, "claude", { cli: CLI }));
    assert.equal(diagnoseHost(repo.dir, vault.db, "claude").tier, 1);
    applySetup(planSetup(repo.dir, "claude", { cli: CLI, ownReadTools: true }));
    assert.equal(diagnoseHost(repo.dir, vault.db, "claude").tier, 2);
    // Gemini docs do not say built-ins can be hidden: never above Tier 1.
    applySetup(planSetup(repo.dir, "gemini", { cli: CLI }));
    assert.equal(diagnoseHost(repo.dir, vault.db, "gemini").tier, 1);
  } finally {
    vault.db.close();
  }
});

test("C9 doctor: observed hooks that never inject degrade to Tier 0; missing session id is reported", async (t) => {
  const repo = await provideOrdersRepo(t);
  applySetup(planSetup(repo.dir, "copilot", { cli: CLI }));
  // Only tool hooks fire, and without a session id.
  await runHook({ host: "copilot", event: "postToolUse", payload: { cwd: repo.dir, toolName: "bash", toolArgs: { command: "cat src/orders.ts" } }, root: repo.dir });
  const vault = await openVault(repo.path(".mortin", "vault.db"));
  try {
    const [report] = runDoctor(repo.dir, vault.db, ["copilot"]);
    assert.equal(report!.tier, 0);
    assert.ok(report!.degraded.some((d) => d.includes("never injected")));
    assert.ok(report!.degraded.some((d) => d.includes("no session id")));
    const rows = vault.db.all<{ name: string }>("SELECT name FROM metric WHERE name IN ('host_capabilities', 'degraded_mode')");
    assert.deepEqual(rows.map((r) => r.name).sort(), ["degraded_mode", "host_capabilities"]);
  } finally {
    vault.db.close();
  }
});

test("setup plans a diff, keeps the user's hooks, and is idempotent", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write(
    ".claude/settings.json",
    JSON.stringify({ hooks: { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "my-lint" }] }] }, model: "x" }),
  );
  await dir.write("CLAUDE.md", "# Project\n");
  const plan = planSetup(dir.dir, "claude", { cli: CLI });
  assert.deepEqual(plan.files.map((f) => path.relative(dir.dir, f.file).replace(/\\/g, "/")).sort(), [".claude/settings.json", ".mcp.json", "CLAUDE.md"]);
  const diff = plan.files.map((f) => renderDiff(dir.dir, f)).join("\n");
  assert.match(diff, /\+.*hook --host claude --event SessionStart/);
  assert.match(diff, /--- \/dev\/null\n\+\+\+ \.mcp\.json/);
  applySetup(plan);

  const settings = JSON.parse(await dir.read(".claude/settings.json"));
  assert.equal(settings.model, "x");
  assert.equal(settings.hooks.PostToolUse.length, 2, "user hook kept, Mortin hook added");
  assert.equal(settings.hooks.PostToolUse[0].hooks[0].command, "my-lint");
  assert.equal(settings.permissions, undefined, "read tools are not denied by default");
  const mcp = JSON.parse(await dir.read(".mcp.json"));
  assert.deepEqual(mcp.mcpServers.mortin.args.slice(1), ["mcp", "--host", "claude"]);
  assert.ok((await dir.read("CLAUDE.md")).includes(INSTRUCTION_SNIPPET));

  assert.equal(planSetup(dir.dir, "claude", { cli: CLI }).files.length, 0, "second run changes nothing");
});

test("setup refuses to merge into a config that is not a JSON object", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write(".gemini/settings.json", "{ not json");
  assert.throws(() => planSetup(dir.dir, "gemini", { cli: CLI }), /not a JSON object/);
});

test("setup run from npx launches hooks and MCP through npx, pinned to the version", async (t) => {
  const dir = await provideTempDir(t);
  const plan = planSetup(dir.dir, "claude", { cli: CLI, npx: "mortin@1.2.3" });
  const settings = plan.files.find((f) => f.file.endsWith("settings.json"))!.after;
  const mcp = JSON.parse(plan.files.find((f) => f.file.endsWith(".mcp.json"))!.after).mcpServers.mortin;
  assert.match(settings, /"npx -y mortin@1\.2\.3 hook --host claude --event SessionStart"/);
  assert.ok(!settings.includes(CLI.replace(/\\/g, "/")), "no path into the npx cache");
  assert.deepEqual(mcp.args.slice(-6), ["npx", "-y", "mortin@1.2.3", "mcp", "--host", "claude"].slice(process.platform === "win32" ? 0 : 1));
  assert.equal(mcp.command, process.platform === "win32" ? "cmd" : "npx");
});
