/**
 * Who is writing rows (§7.5). Each hook call and each MCP server is one
 * process serving one host, so a process-wide value is enough.
 * ponytail: process-global; pass provenance through ToolDeps if one process
 * ever serves two hosts at once.
 */
export interface Provenance {
  host: string | null;
  agent: string | null;
}

let current: Provenance = { host: null, agent: null };

export function setProvenance(next: Provenance): void {
  current = { ...next };
}

export function provenance(): Provenance {
  return current;
}
