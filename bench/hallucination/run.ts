/**
 * Case-wise hallucination benchmark. Every arm (Mortin and each alternative)
 * gets the same repository, the same claims and the same checks, through the
 * freshness harness's `runWindow`. A served claim that the code contradicts at
 * that commit is a hallucination; a withheld claim that still holds is a miss.
 *
 *   node bench/hallucination/run.ts [--arms a,b] [--out bench/results/hallucination.json]
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { pct, renderCost, summarise, runWindow, selectArms, ARM_NAMES, type WindowResult } from "../freshness/run.ts";
import { BASE, CASES, type Files, type HallucinationCase } from "./cases.ts";
import { projectCases } from "./mutate.ts";

/** Arms that call an LLM; they run only when ANTHROPIC_API_KEY is set. */
export const LLM_ARMS = ["mem0", "graphiti", "letta", "cline-memory-bank"];
export const DEFAULT_ARMS = [
  "mortin-full",
  "mortin-nofp",
  "agentmemory",
  "memorix",
  "memorix-suspect-served",
  "serena",
  "aider-repomap",
  "aider-repomap-best",
];

function git(cwd: string, args: string[]): string {
  const r = spawnSync("git", ["-c", "user.name=bench", "-c", "user.email=bench@example.invalid", "-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

function writeFiles(root: string, files: Files): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    if (content === null) {
      try {
        unlinkSync(abs);
      } catch {
        /* already gone */
      }
      continue;
    }
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

/** Build the case's history; returns the start commit and one commit per step. */
export function buildCaseRepo(dir: string, c: HallucinationCase, base: Files = BASE): { start: string; steps: string[] } {
  git(dir, ["init", "-q"]);
  writeFiles(dir, base);
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "start"]);
  const start = git(dir, ["rev-parse", "HEAD"]);
  let files: Files = { ...base };
  const steps: string[] = [];
  for (const [i, step] of c.steps.entries()) {
    files = step(files);
    writeFiles(dir, files);
    files = Object.fromEntries(Object.entries(files).filter(([, v]) => v !== null));
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", `step ${i + 1}`]);
    steps.push(git(dir, ["rev-parse", "HEAD"]));
  }
  return { start, steps };
}

/**
 * A real project's source files as they are on disk (only read). The repo may
 * belong to another Windows user, so git is told to trust it for this one call.
 */
export function projectFiles(root: string, maxFiles = 40): Files {
  const abs = path.resolve(root);
  const r = spawnSync("git", ["-c", `safe.directory=${abs.replace(/\\/g, "/")}`, "-C", abs, "ls-files"], { encoding: "utf8", windowsHide: true });
  if (r.status !== 0) throw new Error(`git ls-files in ${root}: ${r.stderr}`);
  const files: Files = {};
  for (const rel of r.stdout.split("\n").map((l) => l.trim()).filter((l) => /\.(ts|tsx|js|jsx|mjs|py)$/.test(l))) {
    try {
      if (statSync(path.join(abs, rel)).size > 200_000) continue;
      files[rel] = readFileSync(path.join(abs, rel), "utf8").replace(/\r\n/g, "\n");
    } catch {
      continue; // listed but missing on disk
    }
    if (Object.keys(files).length >= maxFiles) break;
  }
  return files;
}

export function renderCases(results: readonly { c: HallucinationCase; w: WindowResult }[]): string {
  const arms = summarise(results.map((r) => r.w)).map((s) => s.arm);
  const cell = (w: WindowResult, arm: string, kind: "h" | "r"): string => {
    const t = w.arms[arm];
    if (!t) return "n/a";
    if (kind === "h") {
      const served = t.served_true + t.served_false;
      return t.served_false === 0 ? `0 / ${served}` : `**${t.served_false} / ${served}**`;
    }
    const truth = t.served_true + t.withheld_true;
    return truth === 0 ? "n/a" : `${Math.round((t.served_true / truth) * 100)}%`;
  };
  const head = (title: string): string[] => [`| case | ${arms.join(" | ")} |`, `|---|${arms.map(() => "---").join("|")}|`].map((l, i) => (i === 0 ? l.replace("| case", `| ${title}`) : l));
  const out: string[] = [
    "## Hallucination by case",
    "",
    `${results.length} cases, ${results.map((r) => r.w.steps).reduce((a, b) => a + b, 0)} commits in all; ${results[0]?.w.files ?? 0} source files.`,
    "Truth is the code at each commit (`claimHolds`), the same check for every arm.",
    "",
    "### Hallucinations: false claims served / claims served (bold = any)",
    "",
    ...head("case"),
  ];
  for (const { c, w } of results) out.push(`| ${c.id} ${c.title} | ${arms.map((a) => cell(w, a, "h")).join(" | ")} |`);
  out.push("", "### Recall: true claims served / true claims", "", ...head("case"));
  for (const { c, w } of results) out.push(`| ${c.id} ${c.title} | ${arms.map((a) => cell(w, a, "r")).join(" | ")} |`);
  out.push("", "### Pooled over all cases (95% bootstrap CI over cases)", "", "| arm | hallucination rate | recall | false served | cases with any hallucination |", "|---|---|---|---|---|");
  for (const s of summarise(results.map((r) => r.w))) {
    const bad = results.filter((r) => (r.w.arms[s.arm]?.served_false ?? 0) > 0).length;
    out.push(`| ${s.arm} | ${pct(s.stale_serve_rate)} | ${pct(s.recall)} | ${s.served_false} of ${s.served} | ${bad} of ${results.length} |`);
  }
  out.push("", renderCost(results.map((r) => r.w)));
  out.push("", "### What each case expects", "", "| case | expected behaviour |", "|---|---|");
  for (const { c } of results) out.push(`| ${c.id} ${c.title} | ${c.expect} |`);
  return out.join("\n");
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { arms: { type: "string" }, out: { type: "string" }, cases: { type: "string" }, project: { type: "string" }, render: { type: "string" } } });
  if (values.render) {
    // Re-render a finished run's JSON without running it again.
    const saved = JSON.parse(readFileSync(values.render, "utf8")) as { cases: (WindowResult & { id: string; title: string })[] };
    const byId = new Map([...CASES, ...projectCases()].map((c) => [c.id, c]));
    process.stdout.write(renderCases(saved.cases.map((w) => ({ c: { ...byId.get(w.id)!, title: w.title }, w }))) + "\n");
    return;
  }
  const base = values.project ? projectFiles(values.project) : BASE;
  const cases = values.project ? projectCases() : CASES;
  if (values.project) process.stderr.write(`${values.project}: ${Object.keys(base).length} source files\n`);
  let arms = values.arms ? values.arms.split(",").map((a) => a.trim()) : [...DEFAULT_ARMS];
  if (!values.arms && process.env.ANTHROPIC_API_KEY) arms.push(...LLM_ARMS);
  arms = arms.filter((a) => ARM_NAMES.includes(a));
  const makeArms = selectArms(arms);
  const only = values.cases?.split(",");
  const results: { c: HallucinationCase; w: WindowResult }[] = [];
  for (const c of cases.filter((x) => !only || only.includes(x.id))) {
    const dir = mkdtempSync(path.join(os.tmpdir(), `mortin-halluc-${c.id}-`));
    try {
      const { start, steps } = buildCaseRepo(dir, c, base);
      const w = await runWindow(dir, `${c.id}`, start, steps, 400, makeArms);
      if (!w) throw new Error(`${c.id}: no claims`);
      results.push({ c, w });
      process.stderr.write(`${c.id} ${c.title}: ${w.claims} claims, ${steps.length} commits\n`);
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
    }
  }
  if (!process.env.ANTHROPIC_API_KEY && !values.arms) {
    process.stderr.write(`note: ANTHROPIC_API_KEY unset, so ${LLM_ARMS.join(", ")} did not run\n`);
  }
  if (values.out) writeFileSync(values.out, JSON.stringify({ arms, cases: results.map((r) => ({ id: r.c.id, title: r.c.title, ...r.w })) }, null, 1));
  process.stdout.write(renderCases(results) + "\n");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  await main();
}
