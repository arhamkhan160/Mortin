/**
 * Multi-host §6: on hosts where Mortin cannot own the read tools, shell
 * commands are how the model reads. This turns the common read idioms into
 * read/search rows and test runs into observations. Anything unrecognised
 * is ignored: a missed read costs a re-read, a false read costs trust.
 */
export type ShellAction =
  | { kind: "read"; path: string; start?: number; end?: number; tail?: number }
  | { kind: "search"; pattern: string; path?: string }
  | { kind: "test"; cmd: string };

/** Minimal POSIX-ish word splitter: quotes and backslash escapes, no expansion. */
export function splitWords(segment: string): string[] {
  const words: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  let has = false;
  for (let i = 0; i < segment.length; i++) {
    const c = segment[i]!;
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < segment.length) cur += segment[++i];
      else cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      has = true;
    } else if (/\s/.test(c)) {
      if (has || cur) words.push(cur);
      cur = "";
      has = false;
    } else {
      cur += c;
      has = true;
    }
  }
  if (has || cur) words.push(cur);
  return words;
}

/** Split on `&&`, `||`, `;`, `|` outside quotes; remember which ones read stdin. */
function segments(cmd: string): { text: string; piped: boolean }[] {
  const out: { text: string; piped: boolean }[] = [];
  let cur = "";
  let quote: string | null = null;
  let piped = false;
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i]!;
    if (quote) {
      if (c === quote) quote = null;
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      cur += c;
      continue;
    }
    const two = cmd.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      out.push({ text: cur, piped });
      cur = "";
      piped = false;
      i++;
    } else if (c === ";" || c === "\n") {
      out.push({ text: cur, piped });
      cur = "";
      piped = false;
    } else if (c === "|") {
      out.push({ text: cur, piped });
      cur = "";
      piped = true;
    } else {
      cur += c;
    }
  }
  out.push({ text: cur, piped });
  return out.filter((s) => s.text.trim().length > 0);
}

const TEST_RE =
  /^(npm|pnpm|yarn|bun)( run)? test\b|^node --test\b|^(py|python3?)( -m)? pytest\b|^pytest\b|^go test\b|^cargo test\b|^(npx )?(jest|vitest|mocha)\b|^mvn( \S+)* test\b|^(\.\/)?gradlew? test\b|^dotnet test\b/;

function lineCount(flagArgs: string[], fallback: number): number {
  for (let i = 0; i < flagArgs.length; i++) {
    const a = flagArgs[i]!;
    if (a === "-n" && flagArgs[i + 1]) return Math.max(1, Number.parseInt(flagArgs[i + 1]!.replace(/^\+/, ""), 10) || fallback);
    const m = /^-n?(\d+)$/.exec(a) ?? /^--lines=(\d+)$/.exec(a);
    if (m) return Math.max(1, Number(m[1]));
  }
  return fallback;
}

/** Non-flag arguments, skipping the value of flags that take one. */
function operands(args: string[], valued: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith("-") && a.length > 1) {
      if (valued.has(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

const GREP_VALUED = new Set(["-e", "-f", "-m", "-A", "-B", "-C", "-g", "--glob", "-t", "--type", "--max-count"]);

export function classifyShell(cmd: string): ShellAction[] {
  const actions: ShellAction[] = [];
  const trimmed = cmd.trim();
  if (TEST_RE.test(trimmed)) return [{ kind: "test", cmd: trimmed }];
  for (const seg of segments(trimmed)) {
    // Drop redirections like `2>/dev/null` and a leading `cd x` is its own segment.
    const words = splitWords(seg.text).filter((w) => !/^\d?>{1,2}/.test(w) && !/^\d?<$/.test(w));
    const [bin, ...args] = words;
    if (!bin) continue;
    if (TEST_RE.test(seg.text.trim())) {
      actions.push({ kind: "test", cmd: seg.text.trim() });
      continue;
    }
    if (bin === "cat" || bin === "type" || bin === "Get-Content" || bin === "gc" || bin === "nl" || bin === "less") {
      for (const p of operands(args, new Set())) actions.push({ kind: "read", path: p });
    } else if (bin === "head") {
      const n = lineCount(args, 10);
      for (const p of operands(args, new Set(["-n", "-c"]))) actions.push({ kind: "read", path: p, start: 1, end: n });
    } else if (bin === "tail") {
      const n = lineCount(args, 10);
      for (const p of operands(args, new Set(["-n", "-c"]))) actions.push({ kind: "read", path: p, tail: n });
    } else if (bin === "sed") {
      // Only the print-a-range idiom: sed -n 'A,Bp' file
      if (!args.includes("-n")) continue;
      const ops = operands(args, new Set(["-e"]));
      const script = args[args.indexOf("-n") + 1] === "-e" ? args[args.indexOf("-n") + 2] : ops[0];
      const m = /^(\d+)(?:,(\d+))?p$/.exec(script ?? "");
      const files = ops.filter((o) => o !== script);
      if (m) for (const p of files) actions.push({ kind: "read", path: p, start: Number(m[1]), end: Number(m[2] ?? m[1]) });
    } else if (bin === "rg" || bin === "grep" || bin === "egrep") {
      const eIndex = args.indexOf("-e");
      const ops = operands(args, GREP_VALUED);
      const pattern = eIndex >= 0 ? args[eIndex + 1] : ops.shift();
      if (!pattern) continue;
      // `x | grep foo` searches stdin, not the repository.
      if (seg.piped && ops.length === 0) continue;
      actions.push(ops.length > 0 ? { kind: "search", pattern, path: ops[0] } : { kind: "search", pattern });
    } else if (bin === "git" && args[0] === "show") {
      // Only `git show HEAD:path` / `git show :path`; other revisions are not the disk file.
      for (const a of args.slice(1)) {
        const m = /^(HEAD)?:(.+)$/.exec(a);
        if (m) actions.push({ kind: "read", path: m[2]! });
      }
    } else if (bin === "git" && args[0] === "grep") {
      const ops = operands(args.slice(1), GREP_VALUED);
      const eIndex = args.indexOf("-e");
      const pattern = eIndex >= 0 ? args[eIndex + 1] : ops.shift();
      if (pattern) actions.push(ops.length > 0 ? { kind: "search", pattern, path: ops[0] } : { kind: "search", pattern });
    }
  }
  return actions;
}
