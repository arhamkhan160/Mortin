import { DEFINITION_RE } from "../core/anchor.ts";

export interface StructuralFact {
  claim: string;
  file: string;
  symbol: string;
  line_start: number;
  line_end: number;
}

export interface ExtractInput {
  file: string;
  /** The lines actually returned to the model, not the whole file. */
  lines: readonly string[];
  /** 1-based line number of lines[0]. */
  offset?: number;
  /** Default 2 (§14 maxFactsPerFile). */
  maxFacts?: number;
  /** (file, symbol) pairs already recorded, for cross-call dedupe. */
  existing?: readonly { file: string; symbol: string | null }[];
}

/**
 * Pure function over a tool result (§12.0 capture point 2). At most
 * `maxFacts` facts per file, deduplicated by (file, symbol).
 */
export function extractStructuralFacts(input: ExtractInput): StructuralFact[] {
  const max = Math.max(0, input.maxFacts ?? 2);
  if (max === 0) return [];
  const offset = input.offset ?? 1;
  const file = input.file;
  const seen = new Set<string>();
  for (const e of input.existing ?? []) {
    if (e.file === file && e.symbol) seen.add(`${e.file}\u0000${e.symbol}`);
  }

  const out: StructuralFact[] = [];
  for (let i = 0; i < input.lines.length && out.length < max; i++) {
    const m = DEFINITION_RE.exec(input.lines[i] ?? "");
    if (!m || !m[1]) continue;
    const symbol = m[1];
    const key = `${file}\u0000${symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const line = offset + i;
    out.push({
      claim: `${symbol} is defined at ${file}:${line}`,
      file,
      symbol,
      line_start: line,
      line_end: line,
    });
  }
  return out;
}
