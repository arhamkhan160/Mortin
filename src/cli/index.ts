#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import path from "node:path";
import { openVault } from "../core/db.ts";
import { repoRoot } from "../core/git.ts";
import { loadConfig, vaultPath, type MortinConfig } from "../plugin/config.ts";
import { logInfo, logWarn } from "../plugin/log.ts";
import { recordMetric } from "../meter/record.ts";
import { buildReport, renderReportMarkdown } from "../meter/report.ts";
import { rememberTool, renderRemember, ToolInputError } from "../tools/remember.ts";
import { recallTool, renderRecall } from "../tools/recall.ts";
import { verifyTool, renderVerify } from "../tools/verify.ts";
import { whyTool, renderWhy } from "../tools/why.ts";
import { deadEndTool, renderDeadEnd } from "../tools/dead-end.ts";
import type { ToolDeps } from "../tools/context.ts";

const VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

const HELP = `mortin — a permanent, verifiable memory for coding agents

Usage:
  mortin remember --claim <text> --file <path> [options]
  mortin recall [filters] [--json]
  mortin verify <drawer-id> [--note <text>] [--json]
  mortin why <drawer-id> [--json]
  mortin dead-end --attempt <text> --why-failed <text> [--files a,b] [--json]
  mortin report [--run <id>] [--vault <path>] [--out <file>] [--json]
  mortin hook --host <claude|codex|gemini|copilot> --event <native-name>
                         host JSON on stdin, host JSON on stdout; never fails the host
  mortin mcp [--host <name>]
                         stdio MCP server: mortin_read, mortin_search, mortin_recall, ...
  mortin setup [--agent <claude|codex|gemini|copilot>] [--own-read-tools] [--yes]
                         wire hooks + MCP for the agents found (or --agent); asks before writing
  mortin --version
  mortin doctor [--host <name>] [--json]
                         probe hook config and recorded hook calls; report the tier

Global options:
  --root <dir>   repository root (default: git top level, else cwd)
  --json         machine-readable output
  -h, --help     show this help

remember options:
  --symbol <name>        anchor to a regex-detected symbol range
  --start <n> --end <n>  1-based inclusive line range
  --kind <kind>          fact|gotcha|dead_end|hypothesis|plan|architecture|exists
  --status <status>      verified|assumed (default: assumed)
  --why <text>           required for dead_end; seeds version 1
  --depends-on <ids>     comma-separated drawer ids
  --task <id>            task drawer instead of a repo drawer
`;

interface Globals {
  root?: string;
  json: boolean;
}

class CliError extends Error {}

function intOpt(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n)) throw new CliError(`${name} must be an integer`);
  return n;
}

function splitList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

async function openDeps(globals: Globals): Promise<{ deps: ToolDeps; config: MortinConfig; close: () => void }> {
  const root = path.resolve(globals.root ?? repoRoot(process.cwd()));
  const loaded = loadConfig(root);
  for (const w of loaded.warnings) logWarn(w);
  const file = vaultPath(root, loaded.config);
  const vault = await openVault(file);
  logInfo(`storage backend: ${vault.backend} (${path.relative(root, file).replace(/\\/g, "/")})`);
  recordMetric(vault.db, { name: "storage_backend", meta: { backend: vault.backend } });
  const deps: ToolDeps = { db: vault.db, root, config: loaded.config };
  return { deps, config: loaded.config, close: () => vault.db.close() };
}

function print(value: string, json: boolean, payload: unknown): void {
  process.stdout.write(`${json ? JSON.stringify(payload, null, 2) : value}\n`);
}

async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      root: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
      claim: { type: "string" },
      file: { type: "string" },
      symbol: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      kind: { type: "string" },
      status: { type: "string" },
      why: { type: "string" },
      "depends-on": { type: "string" },
      task: { type: "string" },
      query: { type: "string" },
      limit: { type: "string" },
      note: { type: "string" },
      attempt: { type: "string" },
      "why-failed": { type: "string" },
      files: { type: "string" },
      vault: { type: "string" },
      run: { type: "string" },
      out: { type: "string" },
      host: { type: "string" },
      event: { type: "string" },
      agent: { type: "string" },
      yes: { type: "boolean", default: false },
      "own-read-tools": { type: "boolean", default: false },
    },
  });
  const { values, positionals } = parsed;
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (values.help || positionals.length === 0) {
    process.stdout.write(HELP);
    return values.help ? 0 : 1;
  }
  const globals: Globals = { root: values.root, json: values.json ?? false };
  const command = positionals[0]!;

  if (command === "remember") {
    if (!values.claim) throw new CliError("remember requires --claim");
    if (!values.file) throw new CliError("remember requires --file");
    const { deps, close } = await openDeps(globals);
    try {
      const result = await rememberTool(deps, {
        claim: values.claim,
        file: values.file,
        symbol: values.symbol,
        line_start: intOpt(values.start, "--start"),
        line_end: intOpt(values.end, "--end"),
        kind: values.kind,
        status: values.status,
        why: values.why,
        depends_on: splitList(values["depends-on"]),
        task_id: values.task ?? null,
      });
      print(renderRemember(result), globals.json, result);
    } finally {
      close();
    }
    return 0;
  }

  if (command === "recall") {
    const { deps, close } = await openDeps(globals);
    try {
      const hits = await recallTool(deps, {
        query: values.query,
        file: values.file,
        symbol: values.symbol,
        kind: values.kind,
        task: values.task,
        limit: intOpt(values.limit, "--limit"),
      });
      print(renderRecall(hits), globals.json, { drawers: hits });
    } finally {
      close();
    }
    return 0;
  }

  if (command === "verify" || command === "why") {
    const id = positionals[1] ?? values.file;
    if (!id) throw new CliError(`${command} requires a drawer id`);
    const { deps, close } = await openDeps(globals);
    try {
      if (command === "verify") {
        const result = await verifyTool(deps, { id, note: values.note });
        print(renderVerify(result), globals.json, result);
      } else {
        const result = whyTool(deps, id);
        print(renderWhy(result), globals.json, result);
      }
    } finally {
      close();
    }
    return 0;
  }

  if (command === "dead-end") {
    if (!values.attempt) throw new CliError("dead-end requires --attempt");
    if (!values["why-failed"]) throw new CliError("dead-end requires --why-failed");
    const { deps, close } = await openDeps(globals);
    try {
      const result = await deadEndTool(deps, {
        attempt: values.attempt,
        why_failed: values["why-failed"],
        files: splitList(values.files),
        task_id: values.task ?? null,
      });
      print(renderDeadEnd(result), globals.json, result);
    } finally {
      close();
    }
    return 0;
  }

  if (command === "report") {
    const root = path.resolve(globals.root ?? repoRoot(process.cwd()));
    const loaded = loadConfig(root);
    for (const w of loaded.warnings) logWarn(w);
    const file = values.vault ? path.resolve(root, values.vault) : vaultPath(root, loaded.config);
    if (!existsSync(file)) throw new CliError(`no vault at ${path.relative(root, file).replace(/\\/g, "/")}`);
    const vault = await openVault(file);
    try {
      const data = buildReport(vault.db, { run: values.run, now: Date.now() });
      const markdown = renderReportMarkdown(data);
      if (values.out) {
        const outFile = path.resolve(root, values.out);
        writeFileSync(outFile, `${markdown}\n`, "utf8");
        if (!globals.json) {
          process.stdout.write(`wrote ${path.relative(root, outFile).replace(/\\/g, "/")}\n`);
        }
      }
      if (!values.out || globals.json) print(markdown, globals.json, data);
    } finally {
      vault.db.close();
    }
    return 0;
  }

  if (command === "hook") {
    const { isHost } = await import("../hosts/events.ts");
    if (!isHost(values.host)) throw new CliError("hook requires --host claude|codex|gemini|copilot");
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    try {
      const { runHook } = await import("../hosts/hook.ts");
      const payload = text.trim().length > 0 ? (JSON.parse(text) as unknown) : {};
      const result = await runHook({ host: values.host, event: values.event ?? null, payload, root: values.root });
      if (result.stdout) process.stdout.write(`${result.stdout}\n`);
    } catch (err) {
      // A hook must never block the host: report and exit 0.
      logWarn(`hook skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
    return 0;
  }

  if (command === "mcp") {
    const { serveStdio } = await import("../hosts/mcp.ts");
    await serveStdio({ root: path.resolve(globals.root ?? repoRoot(process.cwd())), host: values.host ?? null });
    return 0;
  }

  if (command === "setup") {
    const { isHost } = await import("../hosts/events.ts");
    const { applySetup, detectAgents, planSetup, renderDiff } = await import("../hosts/setup.ts");
    const asked = values.agent ?? values.host;
    if (asked !== undefined && !isHost(asked)) throw new CliError("setup --agent must be claude, codex, gemini or copilot");
    const root = path.resolve(globals.root ?? repoRoot(process.cwd()));
    const hosts = asked ? [asked] : detectAgents(root);
    if (hosts.length === 0) throw new CliError("no coding agent found on PATH or in this repo; pass --agent claude|codex|gemini|copilot");
    const cli = fileURLToPath(import.meta.url);
    // Run from npx's throwaway cache: hooks must launch through npx too, pinned to this version.
    const npx = /[\\/]_npx[\\/]/.test(cli) ? `mortin@${VERSION}` : undefined;
    const plans = hosts.map((host) => planSetup(root, host, { cli, npx, ownReadTools: values["own-read-tools"] }));
    const files = plans.flatMap((p) => p.files);
    let write = values.yes === true;
    if (globals.json) {
      if (write) plans.forEach(applySetup);
      print("", true, { plans, written: write });
      return 0;
    }
    process.stdout.write(`Setting up Mortin for: ${hosts.join(", ")}\n\n`);
    for (const f of files) process.stdout.write(`${renderDiff(root, f)}\n\n`);
    for (const n of plans.flatMap((p) => p.notes)) process.stdout.write(`note: ${n}\n`);
    if (files.length === 0) {
      process.stdout.write("already set up: nothing to change\n");
      return 0;
    }
    if (!write && process.stdin.isTTY) {
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question(`\nWrite ${files.length} file(s)? [Y/n] `)).trim().toLowerCase();
      rl.close();
      write = answer === "" || answer === "y" || answer === "yes";
    }
    if (write) {
      plans.forEach(applySetup);
      process.stdout.write(`wrote ${files.length} file(s). Start a new agent session to load Mortin.\n`);
    } else process.stdout.write("nothing written: re-run with --yes to write these files\n");
    return 0;
  }

  if (command === "doctor") {
    const { runDoctor, renderDoctor } = await import("../hosts/doctor.ts");
    const { HOSTS } = await import("../hosts/events.ts");
    const all = ["opencode", ...HOSTS] as const;
    const wanted = values.host ?? null;
    if (wanted !== null && !(all as readonly string[]).includes(wanted)) throw new CliError(`unknown host: ${wanted}`);
    const { deps, close } = await openDeps(globals);
    try {
      const reports = runDoctor(deps.root, deps.db, wanted ? [wanted as (typeof all)[number]] : all);
      print(renderDoctor(reports), globals.json, { backend: deps.db.backend, hosts: reports });
    } finally {
      close();
    }
    return 0;
  }

  throw new CliError(`unknown command: ${command}`);
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    const message = err instanceof CliError || err instanceof ToolInputError ? err.message : err instanceof Error ? err.message : String(err);
    process.stderr.write(`error: ${message}\n`);
    process.exitCode = 1;
  });
