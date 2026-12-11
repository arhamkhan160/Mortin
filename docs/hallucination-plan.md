# Plan: measuring hallucination caused or prevented by memory

Status: plan, written before any hallucination data is collected. It extends
`docs/eval-plan.md` (pre-registration rules apply: every arm and every metric
is reported, including losses).

## What counts as a hallucination here

A statement about the code that is false at the moment it is used. Three sources,
measured separately because they have different fixes:

| source | example | who is at fault |
|---|---|---|
| **S1 stale memory** | memory says `LIMIT = 3`; the code now says 9 | memory served without checking |
| **S2 fabricated memory** | a tool's LLM writes "auth uses JWT" while summarising a diff, and the code never did | the memory tool's own model |
| **S3 agent hallucination** | the agent calls a function that does not exist, or names the wrong file | the agent, possibly misled by S1/S2 |

S1 is what Mortin claims to prevent. S2 only arises in tools that write memory with
an LLM (mem0, Graphiti, Letta, Cline Memory Bank); Mortin writes no memory text of
its own. S3 is the outcome that matters, and the only one that needs a live agent.

## Layer A: memory-level, offline, free (extends bench/freshness)

**A1. Stale-serve rate (S1).** Already measured: false claims served ÷ claims served,
per arm, with bootstrap CIs over windows.

**A2. Fabrication rate (S2).** After each step, each LLM-writing tool returns every
memory it holds, not only the seeded claims. Every memory not equal to a seeded claim
was written by the tool. Each one is checked against the tree at that commit:

1. Extract the checkable references in the text: identifiers (`snake_case`,
   `camelCase`, `CONSTANT`), file paths, and `name = value` pairs.
2. Check each reference: identifier defined in the repo (`findDefinitions` over all
   source files); path exists; `name = value` holds (`CONST_RE`).
3. A memory is **fabricated** if any reference fails, **grounded** if all pass,
   **uncheckable** if it has none.

Report: fabricated ÷ (fabricated + grounded), the uncheckable share, and memories
written per step. A high uncheckable share is itself a finding (vague memory).

**A3. Judge check of the automatic checker.** Sample 100 memories per tool
(stratified: fabricated, grounded, uncheckable). Two raters, you plus a stronger
model than the one under test, label each one true / false / unverifiable against the
code at that commit. Report the checker's precision and recall against your labels,
and Cohen's kappa between raters. If precision is under 0.8, A2 is reported only
as "flagged", not "fabricated".

**A4. Contradiction count.** Pairs of served memories that contradict each other
(the same `name` with different values, or the same symbol with different
signatures). Cheap, fully automatic, and agents are known to pick either side.

## Layer B: agent-level, live pilot (extends the H3 pilot)

Same tasks, arms and repeats as the live pilot in `docs/eval-plan.md`. Hallucination
is scored from the transcript, so every arm is scored the same way.

**B1. Phantom references (S3, automatic).** In every tool call and in the final
patch: paths that do not exist, symbols called or imported that are not defined in
the repo or its dependencies, and line ranges past the end of the file. The reads and
edits that fail because of these are counted too. Unit: per 100 tool calls.

**B2. Stale actions (S1 reaching the agent, automatic).** An edit or claim that
matches a memory that was false at that moment (same symbol, old signature or value).
The pilot's multi-session tasks with a teammate commit in between create these traps.
Unit: traps triggered ÷ traps present.

**B3. False claims in the final answer (S3, judged).** Split the final message into
atomic claims about the code. Each is labelled true / false / unverifiable by the
same two-rater protocol as A3, with arm names hidden. Unit: false ÷ checkable claims.

**B4. Wrong root cause.** Already scored by `bench/score.ts`; reported next to B3
because a confident wrong diagnosis is the costliest hallucination.

## Pre-registered hypotheses and thresholds

- **HL1 (memory):** Mortin's stale-serve rate is at most half that of every arm that
  does not verify (this is H1, restated).
- **HL2 (fabrication):** Mortin's fabrication rate is 0 by construction (it stores
  only agent-written claims tied to code). Reported for the other tools; no
  threshold, because it describes them, not Mortin.
- **HL3 (agent):** with Mortin, B1 + B2 per task is at least 30% lower than host
  default, with the paired bootstrap CI excluding 0, and B3 is no worse.
- **No-go for the hallucination claim:** HL3 fails, or B3 is worse than host default
  by more than 5 points.

## Statistics

- The unit is the task (live) or the window (offline). Rates are ratios of sums with
  seeded bootstrap 95% CIs over units (`bench/stats.ts`).
- Arms are paired by task: Wilcoxon signed-rank on per-task counts, Holm correction
  across HL1 to HL3.
- Sample size: with ~10 tasks × 3 repeats, only a large effect (≥ 30% relative) is
  detectable; say so in the results.

## Cost

- Layer A: free. It runs in the freshness bench on the local Ollama model; A3 needs
  about 2 hours of your labelling per tool.
- Layer B: no extra runs. It reuses the pilot's transcripts; B3 needs about 1 hour of
  labelling per arm.

## Limits

- The local 3B model makes S2 look worse than a frontier model would. Report the
  model with every number, and rerun A2 with a stronger model before drawing
  conclusions about any tool.
- The automatic checker sees only references it can parse; behaviour, intent and
  design claims fall into "uncheckable".
- Transcripts and repos come from one user's work.

## Order of work

1. A2 and A4 in the freshness bench (each LLM bridge gains an `inventory` request).
2. A3 labelling on the first run's output.
3. B1 and B2 in the transcript scorer; reuse them for the live pilot.
4. B3 labelling after the pilot.
