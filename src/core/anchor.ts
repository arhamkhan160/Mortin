/**
 * Regex anchors. v1 ships no native parser (§5/D20): a definition-shaped line
 * is enough to find a symbol, and a small scanner finds its body.
 */
export const DEFINITION_RE =
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|struct|func|def|fn|const|let|var)\s+([A-Za-z_$][\w$]*)/;

export interface Definition {
  symbol: string;
  /** 1-based line number */
  line: number;
}

export interface LineRange {
  /** 1-based, inclusive */
  start: number;
  /** 1-based, inclusive */
  end: number;
}

export function findDefinitions(lines: readonly string[]): Definition[] {
  const out: Definition[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = DEFINITION_RE.exec(lines[i] ?? "");
    if (m && m[1]) out.push({ symbol: m[1], line: i + 1 });
  }
  return out;
}

function indentOf(line: string): number {
  const m = /^[ \t]*/.exec(line);
  return m ? m[0].length : 0;
}

/**
 * Find the closing brace of the block that starts at `start` (0-based line),
 * ignoring braces inside strings and comments. Returns 0-based line index or
 * null when the file has no balanced block (callers fall back to a single line,
 * never to a whole-file anchor).
 */
function braceBlockEnd(lines: readonly string[], start: number): number | null {
  let depth = 0;
  let opened = false;
  let inBlockComment = false;
  for (let li = start; li < lines.length; li++) {
    const line = lines[li] ?? "";
    let inString: '"' | "'" | "`" | null = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]!;
      const next = line[i + 1];
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          i++;
        }
        continue;
      }
      if (inString !== null) {
        if (ch === "\\") {
          i++;
          continue;
        }
        if (ch === inString) inString = null;
        continue;
      }
      if (ch === "/" && next === "/") break;
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inString = ch;
        continue;
      }
      if (ch === "{") {
        depth++;
        opened = true;
      } else if (ch === "}") {
        depth--;
        if (opened && depth === 0) return li;
        if (depth < 0) return li;
      }
    }
  }
  return null;
}

/** Range of the definition at a 1-based line number, or null. */
export function symbolRangeAtLine(lines: readonly string[], line: number): LineRange | null {
  const index = line - 1;
  if (index < 0 || index >= lines.length) return null;
  if (!DEFINITION_RE.test(lines[index] ?? "")) return null;

  const braced = braceBlockEnd(lines, index);
  if (braced !== null) return { start: index + 1, end: braced + 1 };
  if ((lines[index] ?? "").includes("{")) {
    // An unclosed block must never become a whole-file anchor.
    return { start: index + 1, end: index + 1 };
  }

  // Indentation-delimited body (Python, Ruby, YAML-ish): extend while the
  // block is deeper than the definition line. Blank lines are part of it.
  const baseIndent = indentOf(lines[index] ?? "");
  let end = index;
  for (let li = index + 1; li < lines.length; li++) {
    const text = lines[li] ?? "";
    if (text.trim().length === 0) continue;
    if (indentOf(text) <= baseIndent) break;
    end = li;
  }
  return { start: index + 1, end: end + 1 };
}

/** First definition of `symbol` in the file. */
export function findSymbolRange(lines: readonly string[], symbol: string): LineRange | null {
  for (const def of findDefinitions(lines)) {
    if (def.symbol === symbol) return symbolRangeAtLine(lines, def.line);
  }
  return null;
}

export function symbolExists(lines: readonly string[], symbol: string): boolean {
  return findDefinitions(lines).some((d) => d.symbol === symbol);
}

/**
 * Candidate anchors for a moved symbol. Preserves the anchor width: a
 * single-line structural fact stays a single-line anchor, a body anchor gets
 * the symbol's current body range.
 */
export function candidateRanges(
  lines: readonly string[],
  symbol: string,
  originalWidth: number,
): LineRange[] {
  const out: LineRange[] = [];
  const seen = new Set<string>();
  for (const def of findDefinitions(lines)) {
    if (def.symbol !== symbol) continue;
    const range =
      originalWidth <= 1 ? { start: def.line, end: def.line } : symbolRangeAtLine(lines, def.line);
    if (!range) continue;
    const key = `${range.start}:${range.end}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(range);
  }
  return out;
}

/** Anchor for a claim that names a symbol; falls back to the definition line. */
export function anchorForSymbol(lines: readonly string[], symbol: string): LineRange | null {
  return findSymbolRange(lines, symbol);
}
