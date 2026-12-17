/**
 * memorix (npm `memorix`, v1.13.0) as a freshness arm.
 *
 * memorix does its own work: `codegraph refresh` indexes the tree and hashes
 * files and symbols, and `store` binds each memory to code. Freshness is then
 * read the way memorix's own context brief computes it (`collectGraph` in
 * dist/sdk.js): every code ref is evaluated with `evaluateCodeRefFreshness`,
 * and a memory takes the worst status of its refs. Only that evaluation is
 * mirrored here, because memorix does not export it.
 *
 * Isolation: HOME, USERPROFILE and MEMORIX_DATA_DIR point at a scratch folder,
 * so the user's real ~/.memorix is never touched.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import type { Claim, FreshnessArm } from "./run.ts";

const PKG = path.resolve(import.meta.dirname, "..", "competitors", "memorix", "node_modules", "memorix");
const CLI = path.join(PKG, "dist", "cli", "index.js");
const SDK = path.join(PKG, "dist", "sdk.js");

export const memorixInstalled = (): boolean => existsSync(CLI) && existsSync(SDK);

type Status = "current" | "suspect" | "stale";

interface Ref {
  observationId: number;
  fileId: string | null;
  symbolId: string | null;
  capturedFileHash: string | null;
  capturedSymbolHash: string | null;
}

/** Verbatim logic of memorix src/codegraph/freshness.ts evaluateCodeRefFreshness. */
export function evaluateCodeRefFreshness(
  ref: Ref,
  file: { contentHash: string } | undefined,
  symbol: { contentHash: string | null } | undefined,
): Status {
  if (!file) return "stale";
  if (ref.symbolId && !symbol) return "stale";
  if (ref.capturedSymbolHash && symbol?.contentHash) {
    return symbol.contentHash !== ref.capturedSymbolHash ? "suspect" : "current";
  }
  if (ref.capturedFileHash && file.contentHash !== ref.capturedFileHash) return "suspect";
  return "current";
}

const SEVERITY: Record<Status, number> = { current: 1, suspect: 2, stale: 3 };

/** `serveSuspect`: also serve memories memorix marks "suspect", as its brief does (shown as leads to verify). */
export function memorixArm(scratch: string, opts: { serveSuspect?: boolean } = {}): FreshnessArm {
  const home = path.join(scratch, "memorix-home");
  const data = path.join(scratch, "memorix-data");
  mkdirSync(home, { recursive: true });
  mkdirSync(data, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, MEMORIX_DATA_DIR: data };
  let projectId = "";
  const observationIds: (number | null)[] = [];
  /** Memories with no code ref at all: memorix calls these unbound. */
  let unbound = 0;

  const refresh = (root: string): void => {
    const r = spawnSync(process.execPath, [CLI, "codegraph", "refresh", "--json"], {
      cwd: root,
      env,
      encoding: "utf8",
      windowsHide: true,
      timeout: 300_000,
    });
    if (r.status !== 0) throw new Error(`memorix codegraph refresh failed: ${(r.stderr || r.stdout).slice(0, 400)}`);
  };

  return {
    name: opts.serveSuspect ? "memorix-suspect-served" : "memorix",
    processMatch: /memorix/i,
    storage: () => [data, home],
    diagnostics: () => ({ unbound_memories: unbound }),
    async store(claims, root) {
      refresh(root);
      const sdk = (await import(pathToFileURL(SDK).href)) as {
        createMemoryClient(o: { projectRoot: string; dataDir: string; silent: boolean }): Promise<{
          projectId: string;
          store(input: Record<string, unknown>): Promise<{ observation: { id: number } }>;
          close(): Promise<void>;
        }>;
      };
      const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, MEMORIX_DATA_DIR: process.env.MEMORIX_DATA_DIR };
      Object.assign(process.env, { HOME: home, USERPROFILE: home, MEMORIX_DATA_DIR: data });
      try {
        const client = await sdk.createMemoryClient({ projectRoot: root, dataDir: data, silent: true });
        projectId = client.projectId;
        for (const c of claims as readonly Claim[]) {
          try {
            const { observation } = await client.store({
              entityName: c.name,
              type: "discovery",
              title: c.text,
              narrative: c.text,
              facts: [c.text],
              filesModified: [c.file],
              source: "agent",
            });
            observationIds.push(observation.id);
          } catch {
            observationIds.push(null);
          }
        }
        await client.close();
      } finally {
        for (const [k, v] of Object.entries(saved)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      }
    },
    async serve(root) {
      refresh(root);
      const db = new DatabaseSync(path.join(data, "memorix.db"), { readOnly: true });
      try {
        const files = new Map(
          (db.prepare("SELECT id, contentHash FROM code_files WHERE projectId = ?").all(projectId) as { id: string; contentHash: string }[]).map((f) => [f.id, f]),
        );
        const symbols = new Map(
          (
            db
              .prepare(
                `SELECT DISTINCT s.id, s.contentHash FROM code_symbols s
                 INNER JOIN observation_code_refs r ON r.symbolId = s.id
                 WHERE r.projectId = ? AND s.projectId = ? AND s.stale = 0`,
              )
              .all(projectId, projectId) as { id: string; contentHash: string | null }[]
          ).map((s) => [s.id, s]),
        );
        const refs = db.prepare("SELECT * FROM observation_code_refs WHERE projectId = ? ORDER BY observationId, status, id").all(projectId) as unknown as Ref[];
        const worst = new Map<number, { status: Status; symbol: boolean }>();
        for (const ref of refs) {
          const file = ref.fileId ? files.get(ref.fileId) : undefined;
          const symbol = ref.symbolId ? symbols.get(ref.symbolId) : undefined;
          const status = evaluateCodeRefFreshness(ref, file, symbol);
          const prior = worst.get(Number(ref.observationId));
          if (!prior || SEVERITY[status] > SEVERITY[prior.status] || (SEVERITY[status] === SEVERITY[prior.status] && symbol && !prior.symbol)) {
            worst.set(Number(ref.observationId), { status, symbol: symbol !== undefined });
          }
        }
        const served = new Set<number>();
        unbound = 0;
        observationIds.forEach((id, i) => {
          if (id === null) return;
          const w = worst.get(id);
          if (!w) {
            unbound++;
            served.add(i); // not flagged by memorix; its docs call unbound memory a lead, so it is shown
          } else if (w.status === "current" || (opts.serveSuspect && w.status === "suspect")) served.add(i);
        });
        return served;
      } finally {
        db.close();
      }
    },
    close() {},
  };
}
