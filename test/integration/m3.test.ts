import assert from "node:assert/strict";
import { test } from "node:test";
import { utimes } from "node:fs/promises";
import { getDrawer, type Drawer } from "../../src/core/drawers.ts";
import { whyTool } from "../../src/tools/why.ts";
import { installMortin, type InstalledMortin } from "../../src/plugin/install.ts";
import { FakeHost } from "../plugin-host.ts";
import { initGitRepo, provideTempDir, type TempDir } from "../helpers.ts";

const SESSION = "ses_m3";

const TWO_FUNCTIONS = `export function alpha(x: number) {
  return x + 1;
}

// beta is separate
export function beta(y: number) {
  return y * 2;
}
`;

async function rememberViaPlugin(
  host: FakeHost,
  input: Record<string, unknown>,
): Promise<string> {
  const tool = host.currentTools().get("remember");
  assert.ok(tool);
  const result = await tool.execute({ ...input, status: "verified" }, { sessionID: SESSION });
  assert.equal(result.metadata?.error, undefined, result.content);
  const id = result.metadata?.id;
  assert.equal(typeof id, "string");
  return id as string;
}

function status(db: InstalledMortin["runtime"]["db"], id: string): string | null {
  return getDrawer(db, id)?.status ?? null;
}

function setupTwoFunctions(dir: TempDir): Promise<void> {
  return dir.write("src/a.ts", TWO_FUNCTIONS);
}

test("editing one function flips exactly the drawers anchored to it", async (t) => {
  const dir = await provideTempDir(t);
  await setupTwoFunctions(dir);
  await dir.write("src/b.ts", "export function gamma() {\n  return 3;\n}\n");
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  try {
    await host.firePrompt(SESSION, "fix the alpha calculation");
    await host.fireContext(host.contextEvent(SESSION));

    const alpha = await rememberViaPlugin(host, {
      claim: "alpha adds one to its argument",
      file: "src/a.ts",
      symbol: "alpha",
    });
    const beta = await rememberViaPlugin(host, {
      claim: "beta doubles its argument",
      file: "src/a.ts",
      symbol: "beta",
    });
    const gamma = await rememberViaPlugin(host, {
      claim: "gamma returns three",
      file: "src/b.ts",
      symbol: "gamma",
    });

    await dir.write(
      "src/a.ts",
      TWO_FUNCTIONS.replace("return x + 1;", "return x + 2;"),
    );
    await host.fireContext(host.contextEvent(SESSION));

    assert.equal(status(installed.runtime.db, alpha), "stale");
    assert.equal(status(installed.runtime.db, beta), "verified", "the other function is untouched");
    assert.equal(status(installed.runtime.db, gamma), "verified", "the other file is untouched");
  } finally {
    await installed.cleanup();
  }
});

test("comment-only and whitespace-only edits do not flip a verified drawer", async (t) => {
  const dir = await provideTempDir(t);
  await setupTwoFunctions(dir);
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  try {
    await host.firePrompt(SESSION, "tidy the alpha function");
    await host.fireContext(host.contextEvent(SESSION));
    const alpha = await rememberViaPlugin(host, {
      claim: "alpha adds one to its argument",
      file: "src/a.ts",
      symbol: "alpha",
    });

    // Comment inserted inside the anchored body: semantic code is unchanged.
    await dir.write(
      "src/a.ts",
      TWO_FUNCTIONS.replace(
        "export function alpha(x: number) {\n",
        "export function alpha(x: number) {\n  // add one\n",
      ),
    );
    await host.fireContext(host.contextEvent(SESSION));
    const commented = getDrawer(installed.runtime.db, alpha);
    assert.equal(commented?.status, "verified");
    assert.equal(commented?.line_end, 4, "the anchor range moved with the inserted comment");

    // Whitespace-only change: the code tokens read the same, so the status is kept.
    const beforeWhitespace = commented!.fingerprint;
    await dir.write(
      "src/a.ts",
      TWO_FUNCTIONS.replace(
        "export function alpha(x: number) {\n",
        "export function alpha(x: number) {\n  // add one\n",
      ).replace("  return x + 1;", "\treturn x + 1;   "),
    );
    await host.fireContext(host.contextEvent(SESSION));
    const spaced = getDrawer(installed.runtime.db, alpha);
    assert.equal(spaced?.status, "verified");
    assert.notEqual(spaced?.fingerprint, beforeWhitespace, "the fingerprint reflects the new bytes");
  } finally {
    await installed.cleanup();
  }
});

test("a pull that changes three files flips exactly those drawers, with no watcher", async (t) => {
  const dir = await provideTempDir(t);
  const files = ["a", "b", "c", "d"];
  for (const name of files) {
    await dir.write(`src/${name}.ts`, `export function ${name}() {\n  return "${name}";\n}\n`);
  }
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  try {
    await host.firePrompt(SESSION, "pull and check the changed files");
    await host.fireContext(host.contextEvent(SESSION));
    const ids = new Map<string, string>();
    for (const name of files) {
      ids.set(
        name,
        await rememberViaPlugin(host, {
          claim: `${name} returns its own name`,
          file: `src/${name}.ts`,
          symbol: name,
        }),
      );
    }

    // Simulate a pull: three files change on disk while the plugin is idle.
    for (const name of ["a", "b", "c"]) {
      await dir.write(`src/${name}.ts`, `export function ${name}() {\n  return "${name}-changed";\n}\n`);
    }
    await host.fireContext(host.contextEvent(SESSION));

    for (const name of ["a", "b", "c"]) {
      assert.equal(status(installed.runtime.db, ids.get(name)!), "stale", `${name} changed`);
    }
    assert.equal(status(installed.runtime.db, ids.get("d")!), "verified", "d did not change");
  } finally {
    await installed.cleanup();
  }
});

test("a warm stat cache skips hashing and 20 candidates verify inside 20 ms", async (t) => {
  const dir = await provideTempDir(t);
  const names = Array.from({ length: 20 }, (_, i) => `f${i}`);
  for (const name of names) {
    await dir.write(`src/${name}.ts`, `export function ${name}() {\n  return 1;\n}\n`);
  }
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  try {
    await host.firePrompt(SESSION, "inspect twenty files");
    await host.fireContext(host.contextEvent(SESSION));
    for (const name of names) {
      await rememberViaPlugin(host, {
        claim: `${name} returns one`,
        file: `src/${name}.ts`,
        symbol: name,
      });
    }

    // First pass fills the per-process stat cache.
    await host.fireContext(host.contextEvent(SESSION));
    const before = installed.runtime.db.all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM metric WHERE name = 'verify_stat_skipped'",
    )[0]!.n;
    assert.equal(Number(before), 0, "the cold pass hashed every candidate");

    // Touch one file without changing bytes: it must re-hash and stay verified.
    const touched = dir.path("src/f0.ts");
    const now = new Date();
    await utimes(touched, now, now);
    await host.fireContext(host.contextEvent(SESSION));

    const after = installed.runtime.db.all<{ n: number }>(
      "SELECT SUM(value) AS n FROM metric WHERE name = 'verify_stat_skipped'",
    )[0]!.n;
    assert.ok(Number(after) >= 19, `warm stat cache skipped hashing for ${after} drawers`);

    const outcomes = installed.runtime.db.all<{ n: number }>(
      "SELECT COUNT(*) AS n FROM metric WHERE name = 'verify_outcome'",
    )[0]!.n;
    assert.equal(Number(outcomes), 0, "a warm pass reads and classifies nothing");

    const f0 = installed.runtime.db.all<Drawer>("SELECT * FROM drawer WHERE file = 'src/f0.ts'")[0]!;
    assert.equal(f0.status, "verified");

    const ms = installed.runtime.db.all<{ value: number }>(
      "SELECT value FROM metric WHERE name = 'verify_ms' AND task_id = ? ORDER BY id DESC LIMIT 1",
      SESSION,
    )[0]!.value;
    t.diagnostic(`verify_ms=${ms} for 20 candidates on a warm stat cache`);
    assert.ok(Number(ms) <= 20, `verification took ${ms} ms for 20 candidates`);
  } finally {
    await installed.cleanup();
  }
});

test("why prints the full evidence chain, including dependencies and versions", async (t) => {
  const dir = await provideTempDir(t);
  await dir.write("src/a.ts", TWO_FUNCTIONS);
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  try {
    await host.firePrompt(SESSION, "trace the alpha claim");
    await host.fireContext(host.contextEvent(SESSION));
    const base = await rememberViaPlugin(host, {
      claim: "alpha adds one to its argument",
      file: "src/a.ts",
      symbol: "alpha",
    });
    const dep = await rememberViaPlugin(host, {
      claim: "beta doubles its argument",
      file: "src/a.ts",
      symbol: "beta",
      depends_on: [base],
    });

    const result = whyTool(
      { db: installed.runtime.db, root: dir.dir, config: installed.runtime.config },
      dep,
    );
    assert.equal(result.drawer.id, dep);
    assert.equal(result.versions.length, 1, "creation is version 1");
    assert.ok(result.edges.some((e) => e.rel === "depends_on" && e.to_id === base));
    const reached = result.chain.find((node) => node.drawer.id === base);
    assert.ok(reached, "the dependency is reachable from the dependent drawer");
    assert.equal(reached!.versions.length, 1);
    assert.match(reached!.via ?? "", /depends_on/);
  } finally {
    await installed.cleanup();
  }
});

test("deleting an anchored file mid-session resolves to stale and never throws", async (t) => {
  const dir = await provideTempDir(t);
  await setupTwoFunctions(dir);
  initGitRepo(dir.dir);

  const host = new FakeHost(dir.dir);
  const installed = await installMortin(host);
  assert.ok(installed);
  try {
    await host.firePrompt(SESSION, "check the alpha function");
    await host.fireContext(host.contextEvent(SESSION));
    const alpha = await rememberViaPlugin(host, {
      claim: "alpha adds one to its argument",
      file: "src/a.ts",
      symbol: "alpha",
    });

    await dir.remove("src/a.ts");
    const event = host.contextEvent(SESSION);
    await host.fireContext(event); // must not throw

    assert.equal(status(installed.runtime.db, alpha), "stale");
    const chest = event.system.map((part) => part.text).join("\n");
    assert.match(chest, /stale \(call verify before trusting\): 1/);
  } finally {
    await installed.cleanup();
  }
});
