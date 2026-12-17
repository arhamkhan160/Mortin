# Design

## Problem

A coding agent forgets. It reads a file, reasons about it, then compaction
replaces the transcript with a summary that was written by a model, and the
reasoning is gone. The usual fixes make it worse: the agent re-reads the same
files, edits a growing patch, or asks again. The repository itself is a durable
store, but only of code — not of what the agent concluded about the code.

Mortin is a local, verifiable memory that survives compaction, a cleared
session, and a model switch. The thesis is narrow: **capture structural facts
automatically, store pointers rather than source, and re-derive anything that
could have changed.** Everything else follows from those three constraints.

## Why summaries fail

OpenCode's default compaction is lossy in three ways:

1. **It is model-authored.** A summary is a new claim about the session, not a
   record of what was actually read. It can be plausible and wrong, and there is
   no fingerprint to check it against.
2. **It is session-scoped.** The next session starts empty even though the
   repository did not change. The knowledge that mattered outlives the
   transcript that carried it.
3. **It has no staleness model.** A claim copied through three compactions is
   treated as equally true at the end as at the start, even if the file changed
   in between.

Mortin replaces the summary body with a deterministic render of rows: drawer
claims, access rows, counts. If a sentence is in the summary, it traces to a
row. If a row points at bytes that changed, it is stale and says so.

## Design

| Decision | Why |
|---|---|
| Drawers store claims, paths, line ranges, a 16-hex fingerprint, never file contents | A stale duplicate of source is the failure mode we are avoiding (§7, D4) |
| The plugin owns `read_code` / `search_code` | Capture cannot be skipped if every physical read goes through us; `remember` is enrichment, never load-bearing |
| Auto drawers are derived from bytes just read | They are `verified` by construction, then age by the same fingerprint rule as model claims |
| Staleness is lazy: stat, then hash only candidates | Zero background processes, no watcher, no git hooks; the cost is paid at injection, capped, and measured |
| Compaction is a deterministic `renderSummary(db, task)` | No model writes it; the same vault state produces the same bytes |
| `nofp` is a config switch (`verify.enabled`) | The ablation is the product's own confidence check, not a separate fork |
| Node-first tooling, zero native modules | `bun:sqlite` → `node:sqlite` → `sql.js`; only `db.ts` imports a backend |

The chest is built in this order: read-this-task block (files and ranges from
this session's access rows), then ranked drawers under a token budget, then the
single `<chest>` block. Ranking is deterministic and tie-broken by id, so an
unchanged vault and repo render the same bytes.

Verification (`src/core/verify.ts`) is a stat cache plus a git-hunk classifier:

- stat unchanged + drawer already verified → skip the hash;
- hash matches → unchanged;
- hash differs → classify with `git diff -w` from the drawer's commit:
  comment/whitespace-only keeps the status, a body-preserving move re-anchors,
  a missing symbol retires, everything else is stale.

Every failure path (`stat` error, read error, classifier error, range outside
the file) resolves to `stale`, never `verified` (D23).

## What was measured

Only numbers that were actually produced are listed. The benchmark's
model-dependent table is empty on purpose: this machine has no authenticated
live-model session, so the bundled drivers are rehearsals.

| Measurement | Value | Source |
|---|---|---|
| Zero-remember 20-turn session | 20 `read_code` calls → 20 access rows, 6 structural facts, 0 model drawers | `test/integration/m1.test.ts`; `docs/verification.md` §M1 |
| Injection budget | 20/20 calls ≤ 1200 tokens (max 173), ≤ 200 auto facts (max 6) | same |
| 500-drawer vault | 1190 tokens, 446 dropped, exactly one chest block | same |
| Warm-cache verification | **3 ms** (3–5 ms across runs) for 20 candidates, 0 file reads, 0 classification | `test/integration/m3.test.ts` diagnostic |
| Staleness precision | one-function edit flips exactly its drawers; comment-only does not | `test/integration/m3.test.ts` |
| Compaction ownership | 3 forced compactions, every access row `swept=1`, unswept 0, verified drawer still injected, summary byte-identical | `test/integration/m2.test.ts` |
| Bench harness | 3 arms × 6 fixtures = 18 cells, unattended, all `tests_pass=1`, `files_touched=1` in each | `docs/bench.md` (rehearsal) |
| Test suite | 96 Node tests / 94 Bun tests pass; `tsc --noEmit` clean; native check ok | final run in `docs/verification.md` |

The headline claim (“X% fewer files, Y% fewer tokens”) is **not** published. The
harness runs and scores, but a fixture driver applying the reference patch is
not an agent solving a bug. `docs/bench.md` labels every such row.

## What failed

1. **The stat cache returned false-clean drawers.** Two drawers in the same
   file were verified in one model call: the first drawer wrote the new stat,
   and the second saw “stat unchanged” and skipped hashing even though the file
   had changed. Fix: snapshot the cache at call start (`priorStats`) and only
   skip against that snapshot; siblings in the same file still hash. This was
   a correctness bug, not a performance tweak.
2. **Per-drawer metrics blew the 20 ms budget.** Recording a metric row on every
   “stat unchanged” drawer pushed warm verification over the limit (SQLite
   inserts are cheap individually, not forty times per injection). Fix: one
   aggregate `verify_stat_skipped` row per injection. The budget test now
   measures 3–5 ms.
3. **`cp(root, workdir)` cannot copy a repo into its own subdirectory.** The
   first bench run failed with `EINVAL` on Windows because `bench/work` lives
   inside the repository. Fix: copy top-level entries one at a time and copy
   only `bench/fixtures` from `bench/`.
4. **Fixture verify imports were one level short.** Generated tests imported
   `../../src/...` from `bench/fixtures/<id>/`, which resolves to `bench/src`.
   Fix: generate `../../../src/...`, and let `tsc` catch it (it did).
5. **A test expectation was wrong, not the code.** `mapOldLine` expected 10→10
   and 11→13; the correct translation around an insertion is 10→11 and 11→14.
   The test was corrected, and the hunk math is now covered by four unit cases.
6. **The first report hid too much for rehearsals.** It blanked `files_touched`
   and `duration_ms` along with model-dependent columns, which made the harness
   look broken. Fix: only model-dependent columns (`tokens_*`, `reads_*`,
   `remember_calls`, `injections`, `root_cause_correct`) are hidden; structural
   results stay visible.
7. **An earlier plan to remove native tools in `tool.transform` did not
   restore them on dispose.** Removing the plugin must put `read`/`grep` back.
   The transform is re-applied from live state, so the removal moved into the
   `context` hook, where disposing the registration simply stops rewriting the
   tool set. The M1 cleanup test covers this.

## What I would do differently

- **Build the live driver first, then the harness.** The runner, scoring,
  fixtures, and report are all real, but without a model driver the most
  interesting column is empty. A thin driver around an authenticated session
  should have been the first M4 artifact, not the last.
- **Measure the compaction token win directly.** The deterministic summary is
  clearly shorter and contains no model prose, but “session token usage drops
  versus default OpenCode compaction” needs a live A/B. The budget check
  (`compactionBudgetTokens`) is not a substitute for that measurement.
- **Generate fixtures from real bug commits.** Byte-exact replacements make
  reproducible patches, but they produce toy one-line bugs. Real commits would
  exercise multi-file classification, re-anchoring, and the patch guard.
- **Treat the report as a test target from day one.** The rehearsal-column bug
  was found by looking at the generated markdown, not by a test. `report.test.ts`
  now asserts the labelling and the hidden columns.
- **Delete the vault criterion needs a design answer.** “Delete the vault
  mid-session” is not observable through an open SQLite handle (and Windows
  locks the file), so the tested failure is the one that actually happens:
  deleting the anchored file. The lazy path resolves it to `stale` without
  throwing.

## Tradeoffs

| Choice | Gain | Cost |
|---|---|---|
| Lazy verification, no watcher | Zero daemons, no save races, works on Windows | Staleness is visible only at the next injection; a long turn can use an outdated chest |
| Whole-range fingerprints, no body hash column | Re-anchoring is stricter and needs no schema change | A move that also changes indentation goes `stale` instead of re-anchoring (safe direction) |
| Regex anchors | No native module, fast, deterministic | Misses some language constructs; tree-sitter is deferred to v1.1 |
| Deterministic compaction render | No hallucinated summary, byte-identical | Less fluent than a model summary; it is a ledger, not prose |
| Owned read tools | Capture is automatic | The model must use `read_code`; native `read` is removed while installed |
| `sql.js` fallback | Runs anywhere | Whole-DB export on every write; fine for one repo, not for huge vaults |
| Node-first scripts | No Bun required on the build machine | Spec's `bun run bench` is `node bench/runner.ts` here (Bun path verified separately) |
