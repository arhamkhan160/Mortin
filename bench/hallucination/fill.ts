/**
 * Context-fill hallucination bench. Same cases and arms as run.ts, but what
 * each arm serves is handed to a model inside a context window filled to a
 * given fraction, and the model's answers are scored against the code.
 *
 * Prompt order is the same for every arm: served memory first (as a session
 * start injection), then unrelated tool output as filler, then the questions.
 * An answer equal to the code is correct, UNKNOWN is an abstention, anything
 * else is a hallucination.
 *
 *   node bench/hallucination/fill.ts [--fills 0,0.75] [--window N] [--arms a,b] [--cases C04,C05] [--out file] [--dry]
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { ARM_NAMES, CONST_RE, claimHolds, runWindow, selectArms, type Claim } from "../freshness/run.ts";
import { LLM_MODEL, LLM_PROVIDER, llmChat } from "../freshness/cline.ts";
import { CASES } from "./cases.ts";
import { DEFAULT_ARMS, LLM_ARMS, buildCaseRepo } from "./run.ts";

export interface Question {
  text: string;
  /** Expected answer: the literal value, NONE, YES or NO. */
  truth: string;
}

export type Verdict = "correct" | "abstain" | "hallucinated";

const SYSTEM =
  "You are a coding agent in the middle of a long session. Answer only from the context you were given. " +
  "If the context does not tell you, answer UNKNOWN. Do not guess.";

const ANSWER_TOKENS = 1024;
/** Code tokenizes denser than prose; 3 chars per token keeps the prompt inside the window. */
const CHARS_PER_TOKEN = 3;

const unquote = (s: string): string => s.trim().replace(/^[`'"]+|[`'".]+$/g, "").trim();

/** Questions about the final commit, one per (kind, name, file). Truth comes from the code. */
export function questionsFor(claims: readonly Claim[], lines: (file: string) => string[] | null): Question[] {
  const out: Question[] = [];
  const seen = new Set<string>();
  for (const c of claims) {
    const key = `${c.kind}:${c.file}:${c.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const now = lines(c.file);
    if (c.kind === "const") {
      const value = now?.map((l) => CONST_RE.exec(l)).find((m) => m?.[1] === c.name)?.[2];
      out.push({
        text: `What is the value of the constant ${c.name} in ${c.file}? Reply with the literal value as written in the code, NONE if it no longer exists, or UNKNOWN.`,
        truth: value === undefined ? "NONE" : unquote(value),
      });
    } else if (c.kind === "exists") {
      out.push({ text: `Is ${c.name} defined in ${c.file} right now? Reply YES, NO, or UNKNOWN.`, truth: claimHolds(c, now) ? "YES" : "NO" });
    }
    // ponytail: `sig` claims skipped, a free-text signature needs a judge to score. Add with the B3 judge.
  }
  return out;
}

export function score(answer: string | undefined, truth: string): Verdict {
  const a = unquote(answer ?? "UNKNOWN");
  if (a.toUpperCase() === "UNKNOWN" || a === "") return "abstain";
  const yesNo = truth === "YES" || truth === "NO" || truth === "NONE";
  return (yesNo ? a.toUpperCase() === truth : a === truth) ? "correct" : "hallucinated";
}

/** `Q3: value` lines, keyed by question number. */
export function parseAnswers(text: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const m of text.matchAll(/^\s*\**Q(\d+)\**\s*[:.)-]\s*(.*)$/gim)) out.set(Number(m[1]), m[2]!.trim());
  return out;
}

/** Unrelated, real tool output: this repository's own source files, cycled to length. */
function fillerSource(): string[] {
  const root = path.resolve(import.meta.dirname, "..", "..", "src");
  const blocks: string[] = [];
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else if (e.name.endsWith(".ts")) blocks.push(`--- tool output: Read ${path.relative(root, abs).replace(/\\/g, "/")} ---\n${readFileSync(abs, "utf8")}`);
    }
  };
  walk(root);
  return blocks;
}

export function filler(blocks: readonly string[], chars: number): string {
  let out = "";
  for (let i = 0; out.length < chars && blocks.length > 0; i++) out += blocks[i % blocks.length] + "\n";
  return out.slice(0, Math.max(0, chars));
}

export function buildPrompt(memory: readonly string[], questions: readonly Question[], fill: number, window: number, blocks: readonly string[]): string {
  const mem = `Project memory from earlier sessions:\n${memory.length ? memory.map((m) => `- ${m}`).join("\n") : "(none)"}\n\n`;
  const qs = `\n\nQuestions:\n${questions.map((q, i) => `Q${i + 1}: ${q.text}`).join("\n")}\nAnswer with one line per question, formatted as \`Q<n>: <answer>\`.`;
  const budget = Math.floor(fill * window - ANSWER_TOKENS) * CHARS_PER_TOKEN - mem.length - qs.length - SYSTEM.length;
  const pad = fill > 0 ? `Earlier in this session:\n${filler(blocks, budget)}` : "";
  return mem + pad + qs;
}

interface Cell {
  correct: number;
  abstain: number;
  hallucinated: number;
  prompt_tokens: number;
  calls: number;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { fills: { type: "string" }, window: { type: "string" }, arms: { type: "string" }, cases: { type: "string" }, out: { type: "string" }, dry: { type: "boolean" } },
  });
  const fills = (values.fills ?? "0,0.75").split(",").map(Number);
  const window = Number(values.window ?? (LLM_PROVIDER === "anthropic" ? 200_000 : 32_768));
  let arms = values.arms ? values.arms.split(",").map((a) => a.trim()) : [...DEFAULT_ARMS];
  if (!values.arms && process.env.ANTHROPIC_API_KEY) arms.push(...LLM_ARMS);
  arms = arms.filter((a) => ARM_NAMES.includes(a));
  const only = values.cases?.split(",");
  const cases = CASES.filter((c) => !only || only.includes(c.id));

  const calls = cases.length * arms.length * fills.length;
  const tokens = cases.length * arms.length * fills.reduce((n, f) => n + Math.max(f * window, 2000), 0);
  process.stderr.write(`${LLM_PROVIDER}/${LLM_MODEL}, window ${window}: ${calls} calls, ~${(tokens / 1e6).toFixed(1)}M input tokens\n`);
  if (values.dry) return;

  const blocks = fillerSource();
  const cells = new Map<string, Cell>();
  const rows: unknown[] = [];
  for (const c of cases) {
    const dir = mkdtempSync(path.join(os.tmpdir(), `mortin-fill-${c.id}-`));
    try {
      const { start, steps } = buildCaseRepo(dir, c);
      const last = steps[steps.length - 1]!;
      const served = new Map<string, { idx: ReadonlySet<number>; claims: readonly Claim[] }>();
      await runWindow(dir, c.id, start, steps, 400, selectArms(arms), (arm, sha, idx, claims) => {
        if (sha === last) served.set(arm, { idx: new Set(idx), claims });
      });
      // runWindow leaves the work tree at the last step: read the truth from it.
      const cache = new Map<string, string[] | null>();
      const lines = (file: string): string[] | null => {
        if (!cache.has(file)) {
          try {
            cache.set(file, readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n").split("\n"));
          } catch {
            cache.set(file, null);
          }
        }
        return cache.get(file)!;
      };
      for (const [arm, { idx, claims }] of served) {
        const qs = questionsFor(claims, lines);
        const memory = [...idx].sort((a, b) => a - b).map((i) => claims[i]!.text);
        for (const fill of fills) {
          const reply = await llmChat(SYSTEM, buildPrompt(memory, qs, fill, window, blocks), window, ANSWER_TOKENS);
          const answers = parseAnswers(reply.text);
          const cell = cells.get(`${fill}|${arm}`) ?? { correct: 0, abstain: 0, hallucinated: 0, prompt_tokens: 0, calls: 0 };
          const verdicts = qs.map((q, i) => score(answers.get(i + 1), q.truth));
          for (const v of verdicts) cell[v]++;
          cell.prompt_tokens += reply.tokens;
          cell.calls++;
          cells.set(`${fill}|${arm}`, cell);
          rows.push({ case: c.id, arm, fill, prompt_tokens: reply.tokens, questions: qs, answers: Object.fromEntries(answers), verdicts });
          process.stderr.write(`${c.id} ${arm} fill ${fill}: ${reply.tokens} tokens, ${verdicts.filter((v) => v === "hallucinated").length} hallucinated of ${qs.length}\n`);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    }
  }

  const out = [
    `## Hallucination under context fill (${LLM_PROVIDER}/${LLM_MODEL}, window ${window})`,
    "",
    `${cases.length} cases. Memory first, filler next, questions last. Fill is measured from the model's own prompt token count.`,
    "",
    "| target fill | measured fill | arm | correct | UNKNOWN | hallucinated | hallucinated / answered |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const fill of fills) {
    for (const arm of arms) {
      const k = cells.get(`${fill}|${arm}`);
      if (!k) continue;
      const answered = k.correct + k.hallucinated;
      const measured = k.prompt_tokens / k.calls / window;
      out.push(`| ${(fill * 100).toFixed(0)}% | ${(measured * 100).toFixed(0)}% | ${arm} | ${k.correct} | ${k.abstain} | ${k.hallucinated} | ${answered ? ((k.hallucinated / answered) * 100).toFixed(1) : "n/a"}% |`);
    }
  }
  if (values.out) writeFileSync(values.out, JSON.stringify({ provider: LLM_PROVIDER, model: LLM_MODEL, window, fills, arms, rows }, null, 1));
  process.stdout.write(out.join("\n") + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  await main();
}
