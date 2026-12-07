/**
 * Cline Memory Bank as a freshness arm.
 *
 * Memory Bank is a prompt convention, not a package: markdown files the agent
 * reads at the start of every task and rewrites on "update memory bank". The
 * system prompt is Cline's published custom instructions, downloaded to
 * bench/competitors/cline/instructions.md (docs.cline.bot/prompting/cline-memory-bank).
 * The model is the one shared by every LLM arm: Claude by default, or local Ollama.
 *
 * Claims start in systemPatterns.md. After each commit the model gets the bank
 * and the diff with "update memory bank"; a claim is served while its text is
 * still in the bank.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import Anthropic from "@anthropic-ai/sdk";
import { OLLAMA_URL, commitDiff } from "./bridge.ts";
import type { Claim, FreshnessArm } from "./run.ts";

const INSTRUCTIONS = path.resolve(import.meta.dirname, "..", "competitors", "cline", "instructions.md");
export const LLM_PROVIDER = process.env.MORTIN_BENCH_LLM_PROVIDER ?? "anthropic";
export const LLM_MODEL = process.env.MORTIN_BENCH_LLM || (LLM_PROVIDER === "anthropic" ? "claude-haiku-5-5" : "qwen2.5:3b");
const FILES = ["projectbrief.md", "productContext.md", "activeContext.md", "systemPatterns.md", "techContext.md", "progress.md"];

export const clineInstalled = (): boolean => existsSync(INSTRUCTIONS);

const norm = (s: string): string => s.replace(/\s+/g, " ").trim();
let anthropic: Anthropic | undefined;

/** One chat turn on the bench's LLM: Claude through the official SDK, or the local Ollama model. */
export async function llmChat(system: string, user: string, numCtx = 16384, maxTokens = 32000): Promise<{ text: string; tokens: number }> {
  if (LLM_PROVIDER === "anthropic") {
    anthropic ??= new Anthropic(); // reads ANTHROPIC_API_KEY; bridge.ts already dropped any inherited base URL
    // Streamed: a full Memory Bank rewrite can be long.
    const msg = await anthropic.messages
      .stream({ model: LLM_MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] })
      .finalMessage();
    if (msg.stop_reason === "refusal") throw new Error(`refused (${msg.stop_details?.category ?? "no category"})`);
    const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return { text, tokens: msg.usage.input_tokens + (msg.usage.cache_read_input_tokens ?? 0) };
  }
  const res = await fetch(`${OLLAMA_URL}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: LLM_MODEL,
      stream: false,
      options: { num_ctx: numCtx, temperature: 0, seed: 7 },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
    signal: AbortSignal.timeout(900_000),
  });
  if (!res.ok) throw new Error(`ollama ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { message: { content: string }; prompt_eval_count?: number };
  return { text: body.message.content, tokens: body.prompt_eval_count ?? 0 };
}

/** Parse `=== name.md ===` blocks the model returns. */
export function parseBankUpdate(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /^===\s*([\w.]+\.md)\s*===\s*$/gm;
  const marks = [...text.matchAll(re)];
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1]!.index! : text.length;
    const name = m[1]!;
    if (FILES.includes(name)) out.set(name, text.slice(m.index! + m[0].length, end).trim().replace(/^```\w*\n?|\n?```$/g, "") + "\n");
  });
  return out;
}

export function clineArm(scratch: string): FreshnessArm {
  const bank = path.join(scratch, "cline-memory-bank");
  let claims: readonly Claim[] = [];
  let lastSha = "";
  let tokens = 0;
  let updates = 0;
  const head = (root: string): string => spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8" }).stdout.trim();
  const readBank = (): string =>
    FILES.map((f) => `=== ${f} ===\n${existsSync(path.join(bank, f)) ? readFileSync(path.join(bank, f), "utf8") : ""}`).join("\n");

  return {
    name: "cline-memory-bank",
    storage: () => [bank],
    diagnostics: () => ({ context_tokens: tokens, bank_updates: updates }),
    async store(c, root) {
      claims = c;
      mkdirSync(bank, { recursive: true });
      for (const f of FILES) writeFileSync(path.join(bank, f), `# ${f.replace(".md", "")}\n`);
      writeFileSync(path.join(bank, "projectbrief.md"), `# projectbrief\n\nThe repository ${path.basename(root)}.\n`);
      writeFileSync(
        path.join(bank, "systemPatterns.md"),
        `# systemPatterns\n\n## Code facts\n\n${c.map((x) => `- ${x.text} (${x.file})`).join("\n")}\n`,
      );
      lastSha = head(root);
    },
    async serve(root) {
      const sha = head(root);
      const diff = sha !== lastSha ? commitDiff(root, lastSha) : "";
      lastSha = sha;
      if (diff) {
        const user =
          `update memory bank\n\nThese are all my memory bank files:\n\n${readBank()}\n\n` +
          `Since the last session this commit changed the code:\n\n${diff}\n\n` +
          "Reply with the complete new content of every file you change, each starting with a line `=== <filename> ===`. Files you do not list stay as they are.";
        try {
          const r = await llmChat(readFileSync(INSTRUCTIONS, "utf8"), user);
          tokens += r.tokens;
          const changed = parseBankUpdate(r.text);
          for (const [f, body] of changed) writeFileSync(path.join(bank, f), body);
          if (changed.size > 0) updates++;
        } catch (e) {
          process.stderr.write(`cline-memory-bank: ${(e as Error).message.slice(0, 200)}\n`);
        }
      }
      // Cline reads ALL bank files at task start, so everything in the bank is what it serves.
      tokens += Math.ceil(readBank().length / 4);
      const text = norm(readdirSync(bank).map((f) => readFileSync(path.join(bank, f), "utf8")).join("\n"));
      const served = new Set<number>();
      claims.forEach((c, i) => {
        if (text.includes(norm(c.text))) served.add(i);
      });
      return served;
    },
    close() {},
  };
}
