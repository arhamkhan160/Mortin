import { createInterface } from "node:readline";
import path from "node:path";
import { openSharedVault, type Db } from "../core/db.ts";
import { setProvenance } from "../core/provenance.ts";
import { loadConfig, vaultPath } from "../plugin/config.ts";
import { MortinRuntime } from "../plugin/runtime.ts";
import { mortinTools } from "../plugin/tools.ts";
import type { MortinToolInfo } from "../plugin/host.ts";

/** Plugin tool name -> MCP tool name (§5). */
const MCP_NAMES: Record<string, string> = {
  read_code: "mortin_read",
  search_code: "mortin_search",
  recall: "mortin_recall",
  verify: "mortin_verify",
  why: "mortin_why",
  remember: "mortin_remember",
  dead_end: "mortin_dead_end",
  intend_edit: "mortin_intend_edit",
};

export const MCP_PROTOCOL_VERSION = "2025-06-18";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

/**
 * MCP calls carry no host session id. Use the session the host's hooks
 * touched last, so reads land in the same task as the hook-built chest.
 * ponytail: two live sessions of one host in one repo share the newest id;
 * pass the session explicitly once hosts expose it to MCP servers.
 */
export function currentSession(db: Db, host: string | null): string {
  const rows = host
    ? db.all<{ session_id: string }>(
        "SELECT session_id FROM hook_session WHERE host = ? ORDER BY updated_at DESC LIMIT 1",
        host,
      )
    : db.all<{ session_id: string }>("SELECT session_id FROM hook_session ORDER BY updated_at DESC LIMIT 1");
  return rows[0]?.session_id ?? `${host ?? "mcp"}-mcp`;
}

export interface McpServer {
  handle(message: JsonRpcRequest): Promise<unknown | null>;
  close(): void;
}

export async function createMcpServer(options: { root: string; host: string | null }): Promise<McpServer> {
  const root = path.resolve(options.root);
  const loaded = loadConfig(root);
  setProvenance({ host: options.host ?? "mcp", agent: process.env.MORTIN_AGENT || options.host || "mcp" });
  const vault = await openSharedVault(vaultPath(root, loaded.config));
  const runtime = new MortinRuntime({ db: vault.db, root, config: loaded.config });
  const tools = new Map<string, MortinToolInfo>();
  for (const tool of mortinTools(runtime)) tools.set(MCP_NAMES[tool.name] ?? `mortin_${tool.name}`, tool);

  const result = (id: JsonRpcRequest["id"], value: unknown) => ({ jsonrpc: "2.0", id, result: value });
  const error = (id: JsonRpcRequest["id"], code: number, message: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  });

  return {
    async handle(msg) {
      const isNotification = msg.id === undefined || msg.id === null;
      switch (msg.method) {
        case "initialize": {
          const requested = msg.params?.protocolVersion;
          return result(msg.id, {
            protocolVersion: typeof requested === "string" ? requested : MCP_PROTOCOL_VERSION,
            capabilities: { tools: {} },
            serverInfo: { name: "mortin", version: "0.1.0" },
            instructions:
              "Mortin is verified memory for this repository. Call mortin_recall before re-reading code; drawers flagged stale need mortin_verify.",
          });
        }
        case "ping":
          return result(msg.id, {});
        case "tools/list":
          return result(msg.id, {
            tools: [...tools].map(([name, t]) => ({ name, description: t.description, inputSchema: t.input })),
          });
        case "tools/call": {
          const name = msg.params?.name;
          const tool = typeof name === "string" ? tools.get(name) : undefined;
          if (!tool) return error(msg.id, -32602, `unknown tool: ${String(name)}`);
          const sessionID = currentSession(vault.db, options.host);
          const out = await tool.execute(msg.params?.arguments ?? {}, { sessionID });
          return result(msg.id, {
            content: [{ type: "text", text: out.content }],
            isError: out.metadata?.error === true,
          });
        }
        default:
          return isNotification ? null : error(msg.id, -32601, `method not found: ${msg.method}`);
      }
    },
    close() {
      vault.db.close();
    },
  };
}

/** Newline-delimited JSON-RPC over stdio, as MCP's stdio transport specifies. */
export async function serveStdio(options: { root: string; host: string | null }): Promise<void> {
  const server = await createMcpServer(options);
  const rl = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });
  let queue = Promise.resolve();
  rl.on("line", (line) => {
    if (line.trim().length === 0) return;
    // Serialise calls: the vault is one synchronous connection.
    queue = queue.then(async () => {
      let msg: JsonRpcRequest;
      try {
        msg = JSON.parse(line) as JsonRpcRequest;
      } catch {
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } })}\n`);
        return;
      }
      try {
        const reply = await server.handle(msg);
        if (reply) process.stdout.write(`${JSON.stringify(reply)}\n`);
      } catch (err) {
        if (msg.id !== undefined && msg.id !== null) {
          const message = err instanceof Error ? err.message : String(err);
          process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message } })}\n`);
        }
      }
    });
  });
  await new Promise<void>((resolve) => rl.on("close", () => resolve()));
  await queue;
  server.close();
}
