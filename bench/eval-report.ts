/**
 * Renders docs/eval-results.md from the raw results of 1a and 1b and applies
 * the decision rule fixed in docs/eval-plan.md. Never edit the output by hand.
 *
 * Usage: node bench/eval-report.ts [--freshness bench/results/freshness.json ...] (several files are merged by window)
 *          [--replay bench/results/replay.json] [--out docs/eval-results.md]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { mergeWindows, renderFreshness, summarise, type WindowResult } from "./freshness/run.ts";
import { renderReplay, type SessionStats } from "./replay/run.ts";
import { bootstrap, ratioOfSums } from "./stats.ts";

export type Verdict = "go" | "no-go" | "inconclusive" | "not run";

export interface Decision {
  h1: Verdict;
  h1Guard: Verdict;
  h2: Verdict;
  h3: Verdict;
  overall: string;
  reasons: string[];
}

/** The rule from docs/eval-plan.md, verbatim in code. */
export function decide(windows: readonly WindowResult[], liberal: readonly SessionStats[]): Decision {
  const reasons: string[] = [];
  const arms = summarise(windows);
  const full = arms.find((a) => a.arm === "mortin-full");
  // eval-plan.md H1: compare with the best arm that does not verify. memorix checks code
  // freshness itself, so it is reported below but does not decide H1 (no threshold was pre-registered for it).
  // Serena and Aider's repo map re-read live code every time, so they verify by construction too.
  // LLM updaters (mem0, Graphiti, Letta, Cline Memory Bank) never check a claim against code; they only
  // read diffs, so they stay in the comparison (the stricter choice for Mortin).
  const VERIFYING = new Set(["mortin-full", "mortin-body-anchor", "memorix", "memorix-suspect-served", "serena", "aider-repomap", "aider-repomap-best"]);
  const others = arms.filter((a) => !VERIFYING.has(a.arm));
  let h1: Verdict = "not run";
  let h1Guard: Verdict = "not run";
  if (full && others.length > 0) {
    const best = others.reduce((a, b) => (a.stale_serve_rate.estimate <= b.stale_serve_rate.estimate ? a : b));
    const nofp = others.find((a) => a.arm === "mortin-nofp");
    const half = full.stale_serve_rate.estimate <= best.stale_serve_rate.estimate / 2;
    const separate = full.stale_serve_rate.hi < best.stale_serve_rate.lo;
    if (nofp && full.stale_serve_rate.estimate >= nofp.stale_serve_rate.estimate) h1 = "no-go";
    else h1 = half && separate ? "go" : "inconclusive";
    reasons.push(
      `H1: mortin-full stale-serve ${(full.stale_serve_rate.estimate * 100).toFixed(1)}% vs best non-verifying arm (${best.arm}) ` +
        `${(best.stale_serve_rate.estimate * 100).toFixed(1)}%; at most half: ${half}; CIs separate: ${separate}.`,
    );
    h1Guard = full.recall.estimate >= 0.8 ? "go" : "inconclusive";
    reasons.push(`H1 guard: mortin-full recall ${(full.recall.estimate * 100).toFixed(1)}% (needs 80%).`);
    for (const mx of arms.filter((a) => VERIFYING.has(a.arm) && a.arm !== "mortin-full")) {
      const pct = (i: { estimate: number; lo: number; hi: number }): string =>
        `${(i.estimate * 100).toFixed(1)}% [${(i.lo * 100).toFixed(1)}, ${(i.hi * 100).toFixed(1)}]`;
      reasons.push(
        `Reported, not decisive: vs ${mx.arm} (also verifies), stale-serve ${pct(full.stale_serve_rate)} vs ${pct(mx.stale_serve_rate)}; ` +
          `recall ${pct(full.recall)} vs ${pct(mx.recall)}.`,
      );
    }
  }
  let h2: Verdict = "not run";
  if (liberal.length > 0) {
    const upper = bootstrap(
      liberal,
      ratioOfSums<SessionStats>((s) => s.chestCovered - s.chestTokens, (s) => s.redundantInWindow + s.redundantAcrossCompact),
    ).estimate;
    h2 = upper >= 0.2 ? "go" : upper < 0.1 ? "no-go" : "inconclusive";
    reasons.push(`H2: upper bound on net re-read tokens saved ${(upper * 100).toFixed(1)}% (go at 20%, no-go below 10%).`);
  }
  const h3: Verdict = "not run";
  reasons.push("H3: live pilot not run.");
  const all = [h1, h1Guard, h2];
  const overall = all.includes("no-go")
    ? "NO-GO on the claims tested"
    : all.every((v) => v === "go")
      ? "GO to the live pilot (H3 untested)"
      : "INCONCLUSIVE: run the live pilot before building more";
  return { h1, h1Guard, h2, h3, overall, reasons };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      freshness: { type: "string", multiple: true, default: ["bench/results/freshness.json"] },
      replay: { type: "string", default: "bench/results/replay.json" },
      out: { type: "string", default: "docs/eval-results.md" },
    },
  });
  const fresh = {
    windows: mergeWindows(values.freshness!.map((f) => (JSON.parse(readFileSync(f, "utf8")) as { windows: WindowResult[] }).windows)),
  };
  const replay = JSON.parse(readFileSync(values.replay!, "utf8")) as { sessions: SessionStats[]; liberal: SessionStats[] };
  // Local repository names stay out of the committed report.
  const names = new Map<string, string>();
  const windows = fresh.windows.map((w) => {
    if (!names.has(w.repo)) names.set(w.repo, `repo-${names.size + 1}`);
    return { ...w, repo: names.get(w.repo)!, start: "" };
  });
  const d = decide(windows, replay.liberal);
  const md = [
    "# Evaluation results",
    "",
    `Generated by \`node bench/eval-report.ts\` on ${new Date().toISOString().slice(0, 10)} from the raw results of`,
    "`bench/freshness/run.ts` and `bench/replay/run.ts`. The decision rule is the one fixed in `docs/eval-plan.md`.",
    "Do not edit by hand.",
    "",
    "## Verdict",
    "",
    `**${d.overall}**`,
    "",
    `| hypothesis | verdict |`,
    `|---|---|`,
    `| H1 freshness | ${d.h1} |`,
    `| H1 recall guard | ${d.h1Guard} |`,
    `| H2 efficiency | ${d.h2} |`,
    `| H3 no harm (live) | ${d.h3} |`,
    "",
    ...d.reasons.map((r) => `- ${r}`),
    "",
    renderFreshness(windows),
    "",
    renderReplay(replay.sessions, replay.liberal),
    "",
    "## Not yet compared",
    "",
    "- Memory tools in 1b (transcript replay): their hooks need a running daemon or host wiring; not run.",
    "- LLM-based tools (mem0, Graphiti, Letta, Cline Memory Bank) ran on a local 3B model (qwen2.5:3b via Ollama); a frontier model would update memory better.",
    "- Hallucination (fabricated memories, agent-level): planned in docs/hallucination-plan.md, not yet measured.",
    "- agentmemory ran in its standalone MCP fallback (no iii engine); the full daemon was not installed.",
    "- Observation masking and NOTES.md as live agent behaviour: need the live pilot (Layer 2).",
    "",
  ].join("\n");
  writeFileSync(values.out!, md, "utf8");
  process.stdout.write(`${d.overall}\n${d.reasons.join("\n")}\n`);
}

main();
