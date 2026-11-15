#!/usr/bin/env node
import { parseArgs } from "node:util";
import path from "node:path";
import { openVault } from "../core/db.ts";
import { repoRoot } from "../core/git.ts";
import { loadConfig, vaultPath, type MortinConfig } from "../plugin/config.ts";
import { logInfo, logWarn } from "../plugin/log.ts";
import { recordMetric } from "../meter/record.ts";
import { rememberTool, renderRemember, ToolInputError } from "../tools/remember.ts";
import { recallTool, renderRecall } from "../tools/recall.ts";
import { verifyTool, renderVerify } from "../tools/verify.ts";
import { whyTool, renderWhy } from "../tools/why.ts";
import { deadEndTool, renderDeadEnd } from "../tools/dead-end.ts";
import type { ToolDeps } from "../tools/context.ts";

const HELP = `mortin — a permanent, verifiable memory for coding agents

Usage:
  mortin remember --claim <text> --file <path> [options]
  mortin recall [filters] [--json]
  mortin verify <drawer-id> [--note <text>] [--json]
  mortin why <drawer-id> [--json]
  mortin dead-end --attempt <text> --why-failed <text> [--files a,b] [--json]

Global options:
  --root <dir>   repository root (default: git top level, else cwd)
  --json         machine-readable output
  -h, --help     show this help

remember options:
  --symbol <name>        anchor to a regex-detected symbol range
  --start <n> --end <n>  1-based inclusive line range
  --kind <kind>          fact|gotcha|dead_end|hypothesis|plan|architecture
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
    },
  });
  const { values, positionals } = parsed;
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
