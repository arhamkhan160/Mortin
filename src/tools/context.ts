import type { Db } from "../core/db.ts";
import type { MortinConfig } from "../plugin/config.ts";

/** Everything the M0 tools need; the plugin fills the session/task ids in M1. */
export interface ToolDeps {
  db: Db;
  root: string;
  config: MortinConfig;
  session_id?: string | null;
  task_id?: string | null;
}

export function jsonBlock(value: unknown): string {
  return JSON.stringify(value);
}
