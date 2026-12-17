/**
 * agentmemory (npm `@agentmemory/agentmemory`, v0.9.35) as a freshness arm.
 *
 * Runs agentmemory's own standalone MCP server (`agentmemory mcp`), which with
 * no daemon falls back to a local store: memory_save and memory_recall are
 * agentmemory's code, unchanged. The full daemon needs the separate iii engine
 * binary, which is not installed; its README and dist show no code-freshness
 * check either way.
 *
 * Serving: for each claim, recall by the claim's symbol name (what an agent
 * would ask) and count the claim as served if its saved id comes back.
 * Isolation: HOME/USERPROFILE point at scratch and AGENTMEMORY_URL at a dead
 * port, so no real ~/.agentmemory or running daemon is touched.
 */
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import type { Claim, FreshnessArm } from "./run.ts";

const CLI = path.resolve(import.meta.dirname, "..", "competitors", "agentmemory", "node_modules", "@agentmemory", "agentmemory", "dist", "cli.mjs");

export const agentmemoryInstalled = (): boolean => existsSync(CLI);

function mcpClient(home: string) {
  const child: ChildProcess = spawn(process.execPath, [CLI, "mcp"], {
    cwd: path.dirname(CLI), // ponytail: outside scratch, so cleanup is not blocked while the child exits
    env: { ...process.env, HOME: home, USERPROFILE: home, AGENTMEMORY_URL: "http://127.0.0.1:9", AGENTMEMORY_PROBE_TIMEOUT_MS: "200" },
    stdio: ["pipe", "pipe", "ignore"],
    windowsHide: true,
  });
  let buf = "";
  let id = 0;
  const waits = new Map<number, (m: { result?: { content?: { text: string }[] }; error?: unknown }) => void>();
  child.stdout!.on("data", (chunk) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line);
        waits.get(m.id)?.(m);
        waits.delete(m.id);
      } catch {
        // non-JSON noise on stdout is ignored
      }
    }
  });
  const request = (method: string, params: unknown) =>
    new Promise<{ result?: { content?: { text: string }[] }; error?: unknown }>((resolve) => {
      const n = ++id;
      waits.set(n, resolve);
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
    });
  const call = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const m = await request("tools/call", { name, arguments: args });
    if (m.error) throw new Error(`agentmemory ${name}: ${JSON.stringify(m.error).slice(0, 300)}`);
    return m.result?.content?.[0]?.text ?? "";
  };
  return {
    async init() {
      await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mortin-bench", version: "0" } });
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    },
    call,
    close: () => {
      if (child.pid && process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
      else child.kill();
    },
  };
}

export function agentmemoryArm(scratch: string): FreshnessArm {
  const home = path.join(scratch, "agentmemory-home");
  mkdirSync(home, { recursive: true });
  let client: ReturnType<typeof mcpClient> | undefined;
  let stored: { id: string | null; name: string }[] = [];

  return {
    name: "agentmemory",
    processMatch: /agentmemory/i,
    storage: () => [home],
    async store(claims) {
      client = mcpClient(home);
      await client.init();
      stored = [];
      for (const c of claims as readonly Claim[]) {
        const text = await client.call("memory_save", { content: `${c.text} (${c.file})`, type: "fact", concepts: [c.name], files: [c.file] });
        let saved: string | null = null;
        try {
          saved = (JSON.parse(text) as { saved?: string }).saved ?? null;
        } catch {
          saved = null;
        }
        stored.push({ id: saved, name: c.name });
      }
    },
    async serve() {
      const served = new Set<number>();
      const byName = new Map<string, string>();
      for (const name of new Set(stored.map((s) => s.name))) byName.set(name, await client!.call("memory_recall", { query: name, limit: 50 }));
      stored.forEach((s, i) => {
        if (s.id && byName.get(s.name)!.includes(s.id)) served.add(i);
      });
      return served;
    },
    close() {
      client?.close();
    },
  };
}
