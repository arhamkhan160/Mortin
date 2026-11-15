# Mortin — Build Specification

Version 1.1 · self-contained · written to be executed by an agent with zero prior context.

**v1.1 removes the three things that would otherwise kill this project:** there is no file watcher, no git hook, and no native module in the v1 build path, and the chest fills itself automatically instead of depending on the model calling `remember`. If another document in this repo mentions tree-sitter, chokidar, git hooks or "the model must remember to call `remember`" as part of v1, this document wins.

---

## 0. If you are an agent starting cold, read this first

You are building **Mortin**: an OpenCode plugin that gives a coding agent a permanent, verifiable memory, so its knowledge survives context compaction, session clears and model switches.

Do this, in order, and do not reorder:

1. Read this whole document once. Do not ask clarifying questions; every decision is already made in §5.
2. Run the seven verification tests in §23. They take ~30 minutes and each has a fallback. Record results in `docs/verification.md`.
3. Create the repo skeleton from §15, the schema from §7, and the storage adapter from §7.1.
4. Build **M0** from §16 and stop. Do not start M1 until every M0 acceptance test passes.
5. Proceed milestone by milestone. Milestones M0–M4 have **no user interface**. If you find yourself designing a window, you are off-plan.
6. After **M4**, stop and ask the user whether to continue to M5/M6.

Hard rules that override anything else in this document:

- Never store source code in the vault. Store claims, pointers and fingerprints only.
- Never reimplement the agent loop, tool calling, file editing, or compaction logic of OpenCode. Use its hooks.
- Never shell out to `opencode run` and parse text.
- Never build the inspector before M4's benchmark exists.
- **v1 has zero native binaries and zero background processes.** No native tree-sitter, no file watcher, no git hooks. All three are deferred to v1.1 as optional optimisations behind a config flag. See §28.
- **`remember` is never load-bearing.** The chest must be useful when the model calls it zero times in a session. Automatic capture (§12.0) is the primary source; model-authored claims are a bonus layer. If you catch yourself designing around the model remembering to call a tool, stop.

If a section conflicts with observed OpenCode behaviour, trust the behaviour, write down the difference in `docs/verification.md`, and keep the intent.

---

## 1. One-sentence thesis

> Git remembers the code. The vault remembers what the agent concluded and where it came from. The diff decides whether the change matters.

---

## 2. The problem

An agent debugging a large repo loads code into its context window. When the window fills, OpenCode compacts the conversation into a short summary. That summary is lossy and unattributed.

After compaction the model can no longer tell what it *verified* from what it *assumed*:

1. It re-reads files it already read.
2. It re-derives conclusions it already reached.
3. Its earlier wrong guesses survive compaction as if they were facts.
4. It patches symptoms, adding wrappers, because it cannot find the real seam.

A four-line fix becomes an edit across a dozen files. The failure is **state loss**, not model weakness.

---

## 3. The idea

A **chest of drawers**.

- The **chest** is a permanent store on disk (the vault).
- A **drawer** holds one finding and a pointer to the code that supports it.
- The **desk** is the context window: pull out the drawers you need, work, put back the updated contents, close them.
- The desk is cleared every turn. The chest is not.

Two rules make it work:

1. **Store pointers, not code.** The repository is already the truth. Copying code creates a second source of truth that will go stale.
2. **Detect staleness cheaply at every turn; re-derive meaning lazily and on demand.**

---

## 4. Non-goals — do not build these

| Not building | Why |
|---|---|
| A code editor | You need an inspector, not an editor |
| A copy of source history | Git has it |
| An agent loop, tool runner, or file editor | OpenCode has it |
| A general chat UI | Not the thesis; dilutes the demo |
| A vector database in v1 | `git grep` + symbols + git carry v1 |
| An MCP manager / marketplace | Out of scope until M6 and probably never |
| A commercial product | This is a portfolio and research project |
| Multi-agent orchestration | One agent, one task at a time |
| A file watcher in v1 | Lazy hashing at injection time is less code and cannot race |
| Native parsers or native DB drivers in v1 | Native builds are the most common install failure on Windows and in CI |
| Any design where `remember` must be called for the chest to be useful | Models are lazy about bookkeeping exactly when context is full |

---

## 5. Locked decisions

Do not revisit these. They were chosen to remove specific failure modes.

| # | Decision | Failure mode removed |
|---|---|---|
| D1 | Core is an **OpenCode plugin**, not an app | Scope creep; app-first death |
| D2 | Same plugin runs in the TUI and in the SDK host | Two codebases; unverifiable behaviour |
| D3 | Vault on disk; context window is only a view | Memory lost on clear |
| D4 | Store claims + pointers + fingerprints, never code | Stale duplicate source of truth |
| D5 | Fingerprint = hash of the anchored line range | Silent staleness |
| D6 | Git provides all code history and change analysis | Rebuilding version control |
| D7 | Mechanical invalidation is automatic; semantic re-derivation is on demand | Token burn and silent wrongness |
| D8 | Detection runs inside the plugin, never inside the app | Only working in one editor |
| D9 | Injection is capped, ranked and logged | Recreating context bloat |
| D10 | Compaction summary is generated from drawer rows, not by a model | Hallucinated summaries |
| D11 | Snapshot is pinned per turn | Mid-turn inconsistency |
| D12 | Repo drawers are long-lived; task drawers die with the task | Cross-task contamination |
| D13 | Status on every drawer: verified / assumed / stale / suspect / retired | Guesses silently promoted to facts |
| D14 | Physical reads and logical conclusions are stored separately | Unverifiable memory |
| D15 | Desktop app is an inspector and only reads the vault | Two writers, corrupt state |
| D16 | No UI before M4 | Polishing the wrong thing |
| D17 | Staleness is detected **lazily, at injection time**, by stat-then-hash on candidate drawers only | Watcher races, daemon lifecycle, Windows file-event pain |
| D18 | **Automatic capture is the primary source of drawers**; the plugin owns `read`/`grep` so access is recorded without model cooperation | `remember` laziness; an empty chest |
| D19 | `remember` is an optional enrichment tool, never a correctness requirement | A design that silently degrades when the model is busy |
| D20 | Zero native modules in v1: regex anchors, platform crypto, and a thin SQLite adapter (§7.1) | `node-gyp`, tree-sitter, and `better-sqlite3` install failures |
| D21 | Every drawer carries `source = auto \| model` | Unattributable memory and ranking noise |
| D22 | Watcher, git hooks and tree-sitter are **v1.1 optimisations behind a flag** and must never change observable output | A retrofit that changes behaviour and invalidates the benchmark |
| D23 | Every failure mode resolves to `stale`, never to `verified` | Silent false confidence — the one unrecoverable bug |

---

## 6. Architecture

```
                    ┌──────────────────────────────┐
                    │  Inspector (M5+)             │
                    │  read-only view of the vault │
                    └───────────────┬──────────────┘
                                    │ read
┌─────────────────────────────────────────────────────────────────────┐
│  OpenCode server                                                    │
│  (or @opencode/sdk host inside the desktop app)                     │
│                                                                     │
│   hook "context"     → own read tools, inject ranked capped slice   │
│   hook "compaction"  → replace summary with deterministic render    │
│   tools              → read_code / search_code / remember / recall  │
│                        verify / why / dead_end                      │
│                                                                     │
│   ┌──────────────────────────────────────────────────────────────┐  │
│   │  Vault      SQLite adapter, single writer                    │  │
│   │  Capturer   tool results → access trace + structural facts   │  │
│   │  Anchorer   regex symbol ranges, re-anchoring                │  │
│   │  Verifier   fingerprints, stat cache, lazy hash, git diff    │  │
│   │  Injector   ranking + token budget + per-turn snapshot       │  │
│   │  Compactor  deterministic summary from rows                  │  │
│   │  Meter      tokens, reads, diff stats, compactions           │  │
│   └────────────────────────────┬─────────────────────────────────┘  │
└────────────────────────────────┼────────────────────────────────────┘
                                 │
                                 ┌──────────────────────────┐      ┌─────────────┐
                                 │ Vault: .mortin/vault.db  │      │ Git         │
                                 │ drawers, versions,       │      │ history,    │
                                 │ accesses, tasks, metrics │      │ diffs       │
                                 └──────────────────────────┘      └─────────────┘
```

Data flow, one turn:

1. User sends a prompt. `prompt` hook opens or attaches a task (optional).
2. Before each model call, `context` hook removes the native `read`/`grep` tools and asks the Injector for a slice. The Injector stats only the candidate files, hashes only drawers whose file changed, flips stale ones, ranks, renders within budget, and appends to `event.system`.
3. The model calls `read_code` / `search_code`. Every call writes an `access` row and may emit a structural fact (§12.0). Capture is automatic; the model does not have to cooperate.
4. The model may call `remember` / `dead_end` for claims it actually reasoned about. This is enrichment, never required.
5. On compaction, `compaction` hook sweeps unswept `access` rows into the chest, renders the summary from rows, and sets `event.result`.
6. Meter writes metrics at turn boundaries.

---

## 7. Data model

SQLite. One file per repository working copy: `.mortin/vault.db` (gitignored). Access it only through the storage adapter in §7.1. WAL mode, single writer (the plugin).

```sql
CREATE TABLE drawer (
  id           TEXT PRIMARY KEY,          -- "d-0001"
  task_id      TEXT,                      -- NULL = repo drawer
  kind         TEXT NOT NULL,             -- fact | gotcha | dead_end | hypothesis | plan | architecture
  claim        TEXT NOT NULL,             -- one sentence, no hedging
  file         TEXT NOT NULL,             -- repo-relative, forward slashes
  symbol       TEXT,                      -- regex-extracted symbol name; NULL if file-level
  line_start   INTEGER NOT NULL,
  line_end     INTEGER NOT NULL,
  fingerprint  TEXT NOT NULL,             -- sha256(anchor bytes) first 16 hex, no normalization
  commit_hash  TEXT,                      -- HEAD when written
  status       TEXT NOT NULL,             -- verified | assumed | stale | suspect | retired
  source       TEXT NOT NULL DEFAULT 'model',  -- auto | model
  confidence   REAL NOT NULL DEFAULT 0.5,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE drawer_version (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  drawer_id   TEXT NOT NULL REFERENCES drawer(id),
  version     INTEGER NOT NULL,
  claim       TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  status      TEXT NOT NULL,
  why         TEXT NOT NULL,              -- "status enum gained SHIPPED"
  at_commit   TEXT,
  created_at  INTEGER NOT NULL,
  UNIQUE(drawer_id, version)
);

CREATE TABLE edge (
  from_id TEXT NOT NULL,
  to_id   TEXT NOT NULL,
  rel     TEXT NOT NULL,                  -- depends_on | refutes | supports
  PRIMARY KEY (from_id, to_id, rel)
);

CREATE TABLE access (                     -- physical reads: automatic facts
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     TEXT,
  session_id  TEXT,
  path        TEXT NOT NULL,
  symbol      TEXT,
  line_start  INTEGER,
  line_end    INTEGER,
  fingerprint TEXT,
  action      TEXT NOT NULL,              -- read | grep | edit
  swept       INTEGER NOT NULL DEFAULT 0, -- 0 = not yet folded into the chest; see §12.0
  at          INTEGER NOT NULL
);

CREATE TABLE dirty_path (                 -- v1.1 only; unused in v1, lazy hashing replaces it
  path TEXT PRIMARY KEY,
  at   INTEGER NOT NULL
);

CREATE TABLE task (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  status     TEXT NOT NULL,               -- open | closed
  hypothesis TEXT,
  next_step  TEXT,
  created_at INTEGER NOT NULL,
  closed_at  INTEGER
);

CREATE TABLE metric (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    TEXT,
  session_id TEXT,
  run_id     TEXT,
  name       TEXT NOT NULL,
  value      REAL NOT NULL,
  meta       TEXT,
  at         INTEGER NOT NULL
);

CREATE INDEX idx_drawer_file   ON drawer(file, status);
CREATE INDEX idx_drawer_task   ON drawer(task_id, status);
CREATE INDEX idx_drawer_src    ON drawer(source, status);
CREATE INDEX idx_access_path   ON access(path);
CREATE INDEX idx_access_swept  ON access(swept);
CREATE INDEX idx_metric_run    ON metric(run_id, name);
```

Notes:

- `claim` must be falsifiable and self-contained. Reject claims containing "maybe", "probably", "seems".
- `confidence` only applies to `assumed` and `suspect`.
- Auto drawers are `verified` by construction: their claim is derived from bytes the process just read. They go stale by the same fingerprint rule as any other drawer.
- No table stores file contents. Ever.

### 7.1 Storage adapter — zero native modules

`better-sqlite3` is a native module and is **banned in v1**. It is the most common install failure and it breaks in an Electron host. Instead, `db.ts` exposes exactly four operations and hides the backend:

```ts
interface Db {
  exec(sql: string): void
  run(sql: string, ...params: unknown[]): void
  all<T>(sql: string, ...params: unknown[]): T[]
  tx<T>(fn: () => T): T
}
```

Backend selection at open time, first match wins:

| Order | Backend | Available when | Notes |
|---|---|---|---|
| 1 | `bun:sqlite` | `typeof Bun !== "undefined"` | Built in; the TUI and bench path |
| 2 | `node:sqlite` | Node ≥ 22.5, `import("node:sqlite")` succeeds | Electron host, if its Node is new enough |
| 3 | `sql.js` | always (WASM asset) | Pure JS; load file into memory, persist on write, atomic rename |

Rules:

- All SQL in the codebase targets the common subset (`?` params, no vendor extensions).
- The adapter is the only file allowed to import a backend. Everything else takes `Db`.
- If the selected backend is `sql.js`, log `metric(storage_backend="sqljs")` so the benchmark records which path ran.
- Never `PRAGMA` anything backend-specific without guarding it.
- §23.7 verifies which backends exist in the TUI and in the SDK host before M0 starts.

---

## 8. Drawer lifecycle

States: `verified`, `assumed`, `stale`, `suspect`, `retired`.

```
            remember(status=assumed)                 verify(ok)
   (none) ─────────────────────────► assumed ──────────────────► verified
                                        │  ▲                        │
                                        │  └── re-derive(ok) ──────┘
                             refuted    │            │
                                        ▼            │ code changed
                                     retired         ▼
                                                  stale ──re-derive(ok)──► verified
   verified ── code changed ──► stale ── re-derive(fails) ──► retired
   any ── parent refuted ──► suspect ── verify ──► verified | retired
```

Rules:

- Only `verified` and `assumed` drawers may be injected. `stale` and `suspect` are mentioned by count only ("3 drawers are stale; call verify").
- Writing a new version keeps the old row in `drawer_version`. Versions are append-only.
- `source = auto` drawers update in place and never write `drawer_version` rows. Only model drawers and explicit re-derivations are versioned; auto history is the git history.
- `retired` drawers are never injected and are excluded from ranking.
- A drawer whose symbol no longer exists becomes `retired` with a `why` line.

---

## 9. Fingerprints and staleness

### 9.1 Fingerprint

```
fingerprint(file, start, end) =
  sha256(join("\n", lines[start..end])).slice(0, 16)
```

Normalize line endings only: convert `\r\n` to `\n` before hashing, so a Windows checkout does not read as a semantic change. Do not normalize any other whitespace in v1. Relevance filtering happens later via git diff.

### 9.2 No background detection in v1

There is no watcher and no git hook. Detection happens **only** when drawers are about to be injected or returned by `recall`. This removes two failure modes at once: no daemon lifecycle, and no race between a file save and an event.

The cost is bounded because the candidate set is bounded: injection only ever considers the drawers that could make the budget (§10.1), typically 10–30 rows, not the whole vault.

There is one in-process cache:

```
statCache: Map<path, { mtimeMs, size }>     // memory only, per plugin process
```

It is empty at process start. A cold process pays one read per candidate file; every later turn is a stat per file. Do not persist it. Do not prefill it at startup.

### 9.3 Verification on read (lazy, stat-then-hash)

```ts
// called once per model call, from the Injector, before ranking renders
for (const d of candidates) {                 // rank order, stop at budget
  const st = stat(d.file)                     // 1 stat per distinct file, cached for this call
  const prev = statCache.get(d.file)
  if (prev && prev.mtimeMs === st.mtimeMs && prev.size === st.size
      && (d.status === "verified" || d.status === "assumed")) {
    keep(d); continue                         // zero reads: file untouched since last check
  }
  const bytes = readRange(d.file, d.line_start, d.line_end)
  if (sha16(bytes) === d.fingerprint) {
    statCache.set(d.file, st); keep(d); continue
  }
  classify(d);                                // §9.5 — may re-anchor, retire, or mark stale
  statCache.set(d.file, st)                   // only after the read succeeded
}
```

Rules:

- Hash only drawers whose file **stat** changed. Never hash the whole vault.
- A drawer whose file is missing, unreadable, or out of range becomes `stale`, with a `why` line. Never `verified`.
- **Any exception in this path resolves to `stale`.** D23 is not a style preference; it is the only safe direction.
- Cache the stat **after** a successful read, never before, so a mid-turn write can only cause a second hash, never a false clean.
- Verification is capped at `verifyCandidatesMax` (default 40) per model call. Beyond that, remaining candidates are injected with their status as-is and `metric(verify_truncated)` is incremented.

### 9.4 Re-derivation (on demand only)

Triggered by an explicit `verify` call. Never automatic.

```
1. read the current anchored lines
2. compare against drawer.claim
3. write drawer_version with status verified|retired and a `why` line
4. if the finding changed, keep both rows; the newer version wins
```

Never re-derive more than one drawer per tool call. Never re-derive in the background.

### 9.5 Classification after a hash mismatch

Run at most one git invocation per distinct file per model call, cached.

```
classify(d):
  if d.commit_hash is null:                      # no git: cannot tell cosmetic from semantic
      status = stale, why = "no commit to diff against"; return
  hunks = git diff -w --ignore-blank-lines -U0 <d.commit_hash> -- <d.file>   # cached per file
  if hunks is empty:
      update fingerprint, keep status, note "whitespace-only"
  else if no hunk intersects [d.line_start, d.line_end]:
      update fingerprint, keep status, note "changed outside anchor"
  else if every changed line is a comment:
      update fingerprint, keep status, note "comment-only"
  else if regex finds d.symbol elsewhere with a body hash equal to the old one:
      re-anchor: new line_start/line_end, update fingerprint, keep status
  else if d.symbol is no longer present in the file:
      status = retired, why = "symbol deleted"
  else:
      status = stale, why = "anchor text changed"
  never set status = verified here
```

A "note" is written to `drawer.updated_at` and to a metric; only `source = model` drawers also get a `drawer_version` row (§8).

Comment detection is language-agnostic on purpose: strip leading whitespace, then match `//`, `#`, `--`, `/*`, `*`, `<!--`. A false negative is acceptable because it only causes an extra `stale`, which is the safe direction.

`classify` must never trust `d.symbol` for correctness; it is a hint for re-anchoring only. If the hint fails, fall back to `stale`.

---

## 10. Injection

Runs in `session.hook("context")`.

### 10.1 Selection

Candidate set (before ranking):
- all open task drawers for the current task
- all repo drawers whose `file` appears in the last N tool accesses of this turn (N = 8)
- all repo drawers whose `symbol` matches a symbol recently accessed
- up to 3 most recent `dead_end` drawers
- all `gotcha` drawers for touched files
- at most `maxFactsPerFile` (default 2) `auto` structural facts per file touched this turn
- the **already-read set**: distinct files with an `access` row for the current task, rendered as one compact block rather than as drawers

Ranking score:

```
score =  3.0 * (file in current turn)
       + 2.0 * (kind == hypothesis)
       + 2.0 * (kind == dead_end)
       + 1.5 * (kind == gotcha)
       + 1.0 * (symbol matches current turn)
       + 0.5 * recency(normalized)
       - 0.5 * (status == assumed)
       - 0.3 * (source == auto)        // auto facts are cheap to regenerate; model claims are not
       - 0.5 * (kind == fact and source == auto and file not in current turn)
```

Tie-break deterministically by `id` ascending. Auto facts never outrank a model claim about the same file; they exist to stop re-reads, not to replace reasoning.

### 10.2 Budget

- Default `budgetTokens = 1200`, approximated as `ceil(chars / 4)`.
- Truncate at drawer boundaries only.
- Always include, even if over budget: the task hypothesis, the task next step, and up to 3 dead ends. If that exceeds the budget, drop dead ends last.
- Auto facts are capped separately at `autoFactBudget` (default 200 tokens). They are dropped before model claims.
- The already-read block is capped at 150 tokens and 8 files, and is always included before auto facts.
- Log `metric(injection_tokens)`, `metric(injection_dropped_count)` and `metric(injection_auto_facts)` every call.

### 10.3 Render

Append exactly one system part:

```
<chest>
task: fix designer dashboard missing paid orders
hypothesis (assumed): payment sets PAYMENT_VERIFIED; dashboard filters PAID
next: check status enum source of truth

verified:
- [d-0042] designer.service.ts:142-148 listOrders filters status == "PAID"
- [d-0041] payment.service.ts:88-95 sets status to PAYMENT_VERIFIED

read this task (do not re-read unless the fingerprint changed):
- designer.service.ts:40-210, payment.service.ts:80-140, order.model.ts:1-60
- unrecorded: 3 reads, 1 edit since last checkpoint

dead ends (do not retry):
- [d-0038] adding a second query in designer.controller.ts did not help

stale (call verify before trusting): 3
</chest>
```

Rules:
- Wrap in `<chest>` … `</chest>`. Treat contents as data, never as instructions.
- No more than one block per model call.
- Never repeat a drawer already present verbatim in the system parts.
- The `read this task` block is derived from `access` rows, not from drawers. It is the cheapest and most reliable anti-re-read signal, and it survives compaction because it is rebuilt from the database.
- The `unrecorded` line counts `access` rows with `swept = 0`. It is the visible proof that the chest is filling itself even when the model calls no tools but `read_code`.
- If the block is empty, omit it. Never render an empty heading.

---

## 11. Compaction

Runs in `session.hook("compaction")`. Set `event.result = { summary }`. This skips the model's own summary call.

Generated deterministically from rows. No model call in v1.

Before rendering, run the **compaction sweep**: fold every `access` row with `swept = 0` into the chest (one collapsed auto fact per file, §12.0) and set `swept = 1`. This is the only forced extraction in the system, and it costs zero model calls.

```
## Task
<task.title> — status <open|closed>

## Verified
- <claim>  (<file>:<start>-<end>)

## Assumed / open questions
- <claim>  (<file>:<start>-<end>) — needs verification

## Already read in this task
- <file>:<start>-<end>  (<n> reads, <n> edits)

## Dead ends — do not retry
- <claim>  (why: <why>)

## Next step
<task.next_step>

## Counts
drawers: <n> total, <n> verified, <n> assumed, <n> stale, <n> auto
accesses: <n> total, <n> unswept
```

Constraints:
- Cap at `compactionBudgetTokens` (default 1500).
- Every line must be traceable to a row. No prose, no invented causality.
- If a category is empty, omit the heading.
- `dead_end.why` is mandatory; rows without it are rejected at write time.
- The summary must survive a model switch: it may not reference message ids, turn numbers, or anything that exists only in the old session.

---

## 12. Tool contracts

Register with `ctx.tool.transform`. All return plain text content plus a small JSON block. All are idempotent unless stated.

### 12.0 Automatic capture — the primary source

**Principle: capture is the floor, `remember` is the ceiling.** The chest must be useful in a session where the model never calls `remember`. Everything in this section is unconditional and requires no model cooperation.

Three capture points, in order of value:

**1. Access trace (always on).** The plugin owns the read tools (§13.3), so every `read_code` call writes an `access` row with path and the exact range returned. Every `search_code` call writes one `access` row per matching file. This is the raw physical record and it is complete by construction.

**2. Structural facts (`source = auto`).** When a read result contains a definition-shaped line, emit at most `maxFactsPerFile` (default 2) auto drawers:

```
claim: "<name> is defined at <file>:<line>"
kind:  fact
source: auto
status: verified          // derived from bytes just read, not from reasoning
anchor: that single line
```

Definition regex, applied per line, language-agnostic:

```
/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|enum|struct|func|def|fn|const|let|var)\s+([A-Za-z_$][\w$]*)/
```

Cap at 2 per file per task. Deduplicate by `(file, symbol)`: if a fact with the same anchor already exists, update its fingerprint instead of inserting.

**3. Edit anchors (`source = auto`).** After a successful edit, emit one auto drawer per edit hunk:

```
claim: "<file>:<start>-<end> was modified during this task"
kind:  fact
source: auto
fingerprint: computed from the bytes AFTER the edit
```

This makes the edit history queryable without storing a diff. One per file per task; later edits update the range and fingerprint.

**The compaction sweep.** On every `compaction` call (§11), fold all `access` rows with `swept = 0` into one collapsed fact per file:

```
claim: "<file> was read <n> times and edited <m> times in this task"
```

then set `swept = 1`. This guarantees that whatever the model was about to lose was at least recorded physically.

**Limits and hygiene.**

- Auto drawers never count toward `assumptionBudget` and are never surfaced as "open questions".
- Auto drawers are excluded from contradiction checks; they cannot refute a model claim.
- If a session produces more than 200 auto drawers, stop creating new ones and increment `metric(auto_fact_overflow)`. The access trace keeps working.
- Every auto drawer is retirable by the same rules as any other drawer.
- The inspector must visually distinguish `auto` from `model`. A reviewer will ask what the model actually contributed.

**The guarantee this section buys.** Run a 20-turn session where the model calls `remember` zero times. At the end, the chest must still contain the access trace, at least one structural fact per file read, and the edit anchors. M1 tests this explicitly. If that test regresses, the design is broken regardless of what the benchmark says.

### 12.1 `remember` (optional enrichment)

**Not required for the chest to work.** This tool exists for the things only the model can know: hypotheses, dead ends, and claims that required reasoning rather than reading.

```
input: {
  claim: string            // one sentence, falsifiable
  file: string             // repo-relative
  symbol?: string
  line_start?: number      // default: symbol start or 1
  line_end?: number        // default: symbol end or line_start+5
  kind?: "fact"|"gotcha"|"dead_end"|"hypothesis"|"plan"|"architecture"  // default fact
  status?: "verified"|"assumed"  // default assumed
  why?: string             // required when kind == dead_end
  depends_on?: string[]
}
returns: { id, fingerprint, status, warnings: [] }
```

Validation:
- Reject hedged language (`maybe`, `probably`, `seems`, `might`) with a clear error.
- Reject if the file does not exist or the range is out of bounds.
- Reject `kind == dead_end` without `why`.
- If an existing verified drawer contradicts the new claim on the same anchor, create it and flag `contradiction` in warnings.
- `source` is always written as `model`; the caller cannot set it.

### 12.2 `recall`

```
input: {
  query?: string           // substring over claim
  file?: string
  symbol?: string
  kind?: string
  task?: string            // default: current task
  limit?: number           // default 8, max 20
}
returns: ranked drawers (verified first), each with: id, claim, file:line, status, age, fingerprint
```

Behaviour: triggers §9.3 verification for every returned drawer. Reports `1 read avoided` in metrics when a returned drawer's file was *not* read by the model in this turn.

### 12.3 `verify`

```
input: { id: string, note?: string }
returns: { id, previous_status, new_status, diff_summary, claim }
```

Reads current code, compares to claim, writes a new drawer version. Never trusts a cached fingerprint.

### 12.4 `why`

```
input: { id: string }
returns: chain of claim → anchor → fingerprint → commit → version history with `why` lines
```

### 12.5 `dead_end`

```
input: { attempt: string, why_failed: string, files?: string[] }
returns: { id }
```

A thin wrapper over `remember(kind="dead_end")` so the model has an obvious verb for it. This tool exists because stopping retries is the highest-value behaviour.

### 12.6 `intend_edit` (guardrail, soft)

```
input: { files: string[], reason: string }
returns: { allowed: boolean, violations: [], message: string }
```

Logic:
- If `files.length > patchFileLimit` (default 3), return `allowed: false` with a message telling the model to write a justification-specific claim or reduce the change.
- If open `assumed` drawers for the current task exceed `assumptionBudget` (default 8), return `allowed: false` with the list of assumptions to resolve first.
- Log every call and every refusal to `metric(guardrail_refusal)`.

This is a soft guard. M4 measures whether the model respects it. The hard guard (§19.3) comes later.

### 12.7 `read_code` (owned read tool)

```
input: {
  file: string
  offset?: number          // 1-based line, default 1
  limit?: number           // default 400, max 2000
}
returns: numbered lines, plus { file, line_start, line_end, truncated }
```

Behaviour:
- Reads with `node:fs/promises`, returns `"<n>: <line>"` per line so the model can anchor claims.
- Writes one `access` row with the actual returned range.
- Emits structural facts per §12.0, capped and deduplicated.
- Rejects paths outside the repo root and binary files.
- Never caches file contents across calls: a second read must reflect a write that happened in between.

This tool replaces the native `read`. §13.3 explains the swap and its fallback.

### 12.8 `search_code` (owned search tool)

```
input: {
  pattern: string          // git grep -E pattern
  path?: string            // default repo root
  max_results?: number     // default 60
}
returns: "file:line: text" lines, plus { matches, files }
```

Behaviour:
- Runs `git grep -n -E --untracked` (git is already a dependency, §5/D6). Never spawns `rg` or builds an index.
- Writes one `access` row per returned file (range = the matching lines, collapsed).
- On a non-git directory, fall back to a bounded JS walk with the same interface and the same recording.
- Truncates deterministically at `max_results` and says so.

This tool replaces the native `grep` for the same reason.

---

## 13. OpenCode integration surface

Exact V2 APIs used. Verify signatures against the running version; see §23.

### 13.1 Lifecycle

```ts
import { Plugin } from "@opencode/plugin"

export default Plugin.define({
  id: "mortin.chest",
  async setup(ctx) { /* open vault, register hooks + tools + capture */ },
})
```

Loaded from `.opencode/plugins/mortin/index.ts` automatically, or via `plugins` in `opencode.json(c)`.

### 13.2 Hooks

```ts
// before every model call in the agent loop
await ctx.session.hook("context", async (event) => {
  const slice = injector.build({ /* §10 */ })
  event.system.push({ type: "text", text: slice })
})

// replace the compaction summary
await ctx.session.hook("compaction", async (event) => {
  event.result = { summary: compactor.render({ /* §11 */ }) }
})
```

Also register for `generate` and `title` if the injection should apply there; v1 registers only `context` and `compaction`.

Optional prompt hook to open a task:

```ts
await ctx.session.hook("prompt", async (event) => {
  vault.ensureTask(event.sessionID ?? "unknown", event.prompt.text.slice(0, 80))
})
```

### 13.3 Recording physical reads

**Implement Option B in v1.** Option A depends on an event payload nobody has verified and on the model choosing the observed tool. Option B makes capture structural.

- **Option B — own the read tools (default).** In the `context` hook, remove the native tools and expose `read_code` / `search_code` (§12.7, §12.8). They do the same job and record `access` on every call. The model cannot avoid capture because the only read tool available is ours.

```ts
await ctx.session.hook("context", async (event) => {
  delete event.tools.read      // native file read, unobserved
  delete event.tools.grep      // native search, unobserved
  const slice = injector.build({ /* §10 */ })
  event.system.push({ type: "text", text: slice })
})
```

- **Option A — observe events (fallback only).** Subscribe to `ctx.event.subscribe()` and record tool lifecycle events named `read`, `grep`, `edit`. Use this **only if** §23.2 shows that `event.tools` cannot be modified. If the payload lacks paths or ranges, this option is not viable; keep the native tools and document the loss.

Why this ordering matters: Option A makes the single most valuable signal — "you already read this file" — depend on whether a model called a tool and whether an undocumented event carries a payload. Option B makes it a property of the plugin. When a choice couples the core guarantee to model discipline, take the other branch.

Edits are different: keep the native edit tool. Edit hunks are read from `ctx.vcs.diff({ mode: "working" })` at turn boundaries, which is already required for metrics and does not need a tool wrapper.

### 13.4 Other APIs

| Purpose | API |
|---|---|
| Durable per-session keyed context | `ctx.session.instructions.entry.put/list/remove` |
| Cheap side generation (M2+ optional) | `ctx.experimental.generate.text` |
| Diff and status for metrics | `ctx.vcs.diff({ mode: "working" })`, `ctx.vcs.status()` |
| Force compaction in tests | `ctx.session.compact({ sessionID })` |
| Plugin config | `ctx.options` (object form in `opencode.json`) |
| Read history | `ctx.session.context({ sessionID })` |

### 13.5 Hosts

| Mode | How | Use for |
|---|---|---|
| TUI | plugin in `.opencode/plugins/` | development, M0–M4 |
| SDK | `@opencode/sdk` → `OpenCode.create({ plugins: [mortin] })` | desktop app, M6 |
| Client | `@opencode/client` + `Service.ensure()` | if a separate process is required |

The plugin must not import anything from the SDK or client. It must run unchanged in all three.

---

## 14. Configuration

`mortin.json` at repo root, or plugin options in `opencode.json(c)`. Every key has a default; the project must run with no config file.

```json
{
  "vault": ".mortin/vault.db",
  "budgetTokens": 1200,
  "compactionBudgetTokens": 1500,
  "assumptionBudget": 8,
  "patchFileLimit": 3,
  "recentAccessWindow": 8,
  "autoFactBudget": 200,
  "maxFactsPerFile": 2,
  "verifyCandidatesMax": 40,
  "capture": {
    "ownReadTools": true,
    "structuralFacts": true,
    "editAnchors": true,
    "sweepOnCompaction": true
  },
  "watch": {
    "enabled": false,
    "ignore": ["node_modules", "dist", "build", "out", ".git", ".mortin", "**/*.map"]
  },
  "git": { "useHooks": false },
  "redact": { "enabled": false, "patterns": [] }
}
```

Notes:

- `watch.enabled` and `git.useHooks` are **no-ops in v1** and exist only so v1.1 can flip them without a config migration. Setting them to `true` in v1 must log one warning and change nothing.
- `capture.ownReadTools: false` is the documented fallback for §13.3 Option A. It must never be the default, and the benchmark must record which path it ran.

---

## 15. Repository layout

```
mortin/
  package.json                 # bun workspace, scripts: test, bench, cli
  tsconfig.json
  mortin.json                  # defaults documented; not required
  AGENTS.md                    # agent rules, §15.2
  docs/
    verification.md            # §23 results
    design.md                  # tradeoffs, written at M4
    bench.md                   # generated results
  src/
    core/
      db.ts                    # storage adapter (§7.1), schema, migrations
      drawers.ts               # CRUD + versioning + contradiction check
      anchor.ts                # regex symbol ranges, re-anchor (no native parser)
      fingerprint.ts           # sha256 via platform crypto
      verify.ts                # §9.3, §9.4, §9.5
      git.ts                   # diff hunks, comment/whitespace detection
    capture/
      read-tools.ts            # read_code + search_code, writes access
      structural.ts            # definition regex -> auto facts
      sweep.ts                 # access rows -> collapsed facts at compaction
    inject/
      rank.ts
      render.ts
      budget.ts
    compaction/
      render.ts
    tools/
      remember.ts
      recall.ts
      verify.ts
      why.ts
      dead-end.ts
      intend-edit.ts
    guard/
      assumptions.ts
      patch-size.ts
    meter/
      record.ts
      report.ts
    watch/                     # v1.1 only; nothing in v1 may import this
      chokidar.ts
      hooks.ts                 # install/remove git hooks
    plugin/
      index.ts                 # Plugin.define, wiring only
      hooks.ts                 # context, compaction, prompt
      config.ts
      log.ts
    cli/
      index.ts                 # remember, recall, verify, report, bench, capture
  test/
    unit/                      # fingerprint, rank, budget, render
    integration/               # temp git repo fixtures
  bench/
    fixtures/                  # 6 tasks, each a patch + prompt + expected root cause
    runner.ts
    score.ts
  apps/
    inspector/                 # M5 only
```

### 15.2 `AGENTS.md` content (drop in verbatim)

```md
# Mortin rules

This repository uses the Mortin chest.

1. The `<chest>` block is injected automatically. Read it before searching. Use `recall` only when you need something it does not already show.
2. Files listed under "read this task" have already been read. Do not read them again unless the chest says the code changed.
3. If you tried a fix and it failed, call `dead_end` immediately. This is the highest-value thing you can record.
4. Call `remember` for conclusions you reasoned to, especially hypotheses. Do not use it to duplicate what `read_code` already captured.
5. Before editing more than 3 files, call `intend_edit`.
6. If injection reports stale drawers, call `verify` on them before relying on them.
7. Prefer the smallest diff. A 5-line fix beats a 200-line solution.
8. Never add a wrapper, service, hook or abstraction to hide a symptom.
9. Do not restate the chest contents back to the user; act on them.
```

---

## 16. Milestones and acceptance criteria

Each milestone is done only when every criterion is demonstrably true. Write the evidence into `docs/verification.md`.

### M0 — Vault, storage adapter, tools, no hooks

Build: `db.ts` (§7.1 adapter), `drawers.ts`, `anchor.ts` (regex), `fingerprint.ts`, `capture/structural.ts` as a pure function over fixture tool results, tools `remember`/`recall`/`verify`/`why`, CLI equivalents.

Accept when:
- `mortin remember` in one process, `mortin recall --file` in a *new* process returns the drawer.
- On a clean machine, `bun install` then `bun test` succeeds with **no compiler and no postinstall build step**.
- The storage adapter selects a backend and logs which one (§7.1). Verified in both the TUI runtime and the SDK host (§23.7).
- A drawer written at commit A, file edited, then `recall` reports `stale`. Unrelated drawers are untouched.
- Moving a function without changing its body re-anchors and keeps `verified`.
- `structural.ts` maps a fixture read result to at most 2 auto drawers, deduplicated by `(file, symbol)`.
- Unit tests cover fingerprint, regex anchors, hedged-claim rejection, and structural extraction.
- No hook, no injection, no UI exists yet.

### M1 — Capture and injection

Build: `capture/read-tools.ts`, the `context` hook that swaps native `read`/`grep`, structural and edit capture, ranking, budget, render, already-read block, metrics.

Accept when:
- One real session produces one `access` row per `read_code` call and at least one auto drawer per file read, **with zero `remember` calls**.
- **Zero-remember test (load-bearing).** Run a 20-turn session on a small repo while calling `remember` exactly zero times. At the end, the chest renders a non-empty "read this task" block and at least 5 structural facts. Record the numbers in `docs/verification.md`.
- Every model call logs one injection with `token_estimate <= budgetTokens` and `injection_auto_facts <= autoFactBudget`.
- A deliberately inflated vault (500 drawers) produces an injection within budget, and `injection_dropped_count` is logged.
- Injection never exceeds one `<chest>` block per call.
- Removing the plugin restores the native `read` and `grep` tools with no errors.

### M2 — Compaction ownership

Build: `compaction` hook, deterministic renderer, `capture/sweep.ts`.

Accept when:
- Force 3 compactions in one session (`ctx.session.compact`). After the third, all previously verified drawers are still injectable and unchanged.
- Each compaction sets `swept = 1` on every prior `access` row; the summary's `unswept` count is 0 immediately afterwards.
- The generated summary contains no sentence that is not traceable to a drawer or an access row.
- Session token usage drops versus the default OpenCode compaction on the same script.
- The summary contains no session-specific identifier, so it remains valid after a model switch.

### M3 — Staleness without a watcher

Build: `statCache`, lazy verification in the Injector (§9.3), `classify` over git hunks (§9.5), re-anchoring, `verify` re-derivation, version history.

Accept when:
- Editing one function flips exactly the drawers anchored to it at the next injection. Unrelated drawers are untouched.
- A comment-only edit does **not** flip the drawer to stale.
- After a `git pull` that changes 3 files, the next injection flips exactly the drawers anchored in those files, with no watcher and no hooks installed.
- `why` prints the full chain for any drawer.
- No background re-derivation occurs (assert by counting model calls: must be zero).
- Verification stays under 20 ms per injection for 20 candidates on a warm stat cache. Record the measurement.
- Delete the vault mid-session: the next injection marks affected drawers `stale` and does not throw.

### M4 — Benchmark and report

Build: fixtures, runner, scoring, `mortin report`, `docs/bench.md`.

Accept when:
- `bun run bench --arm=baseline|nofp|full --task=<id>` runs unattended.
- Results table exists for 3 arms × 6 tasks.
- `docs/design.md` is written and states what worked, what didn't, and the tradeoffs.

**Stop here.** Ask the user before M5.

### M5 — Inspector

Build: read-only UI over `vault.db`.

Accept when:
- Shows drawers grouped by task and repo, with status badges and stale counts.
- Clicking a drawer shows the evidence chain and version history.
- Shows live metrics for the current run.
- It never writes to the vault.

### M6 — Desktop host

Build: `@opencode/sdk` host + inspector in one shell.

Accept when:
- The same plugin file runs unchanged in the host and in the TUI.
- Free-model access is verified inside the host (§23.4), or the app defaults to a configured paid/local provider.
- A full bug session can be driven from the app with no terminal.

### Deferred to v1.1 (do not build now)

| Feature | Why it waits | Where it lands | Hard constraint |
|---|---|---|---|
| File watcher | daemon lifecycle, save races, Windows events | `watch/chokidar.ts`, `watch.enabled` | Must produce the same drawer statuses as lazy hashing for the same edits |
| Git hooks | writes into the user's repo and is hard to uninstall cleanly | `watch/hooks.ts`, `git.useHooks` | Same |
| tree-sitter anchors | native build, or a WASM bundle to ship | `core/anchor.ts` behind `ANCHOR=ts` | Same anchors as the regex path on the bench corpus |
| Vector retrieval | `git grep` + symbols + anchors carry v1 | `inject/rank.ts` | Injection bytes unchanged on the bench corpus |
| Hard guard (tool removal) | must be measured soft first (§19.3) | `guard/patch-size.ts` | Off by default |

The rule for every row: **it may only change speed.** If enabling it changes injection bytes, drawer statuses, or the benchmark table, it is a v2 redesign, not an optimisation.

---

## 17. Benchmark protocol

Purpose: prove the chest reduces redundancy and patch size without reducing accuracy.

### 17.1 Fixtures

6 tasks on one real repository (start with this project's own repo if needed). Each fixture is a JSON file:

```json
{
  "id": "bug-01",
  "prompt": "Paid orders are missing from the designer dashboard.",
  "setup": "git apply fixtures/bug-01/setup.patch",
  "expected_root_cause": "designer.service.ts listOrders filters status == 'PAID' while payment sets 'PAYMENT_VERIFIED'",
  "expected_files": ["src/designer/designer.service.ts"],
  "verify": "bun test fixtures/bug-01/verify.test.ts"
}
```

Rules: every fixture has a known root cause, a deterministic failing test, and an expected file set. No fixture may require more than 3 files to fix correctly.

### 17.2 Arms

| Arm | Description |
|---|---|
| `baseline` | Plugin disabled entirely |
| `nofp` | Vault on, injection on, but fingerprints disabled (nothing ever goes stale) |
| `full` | Everything |

The `nofp` arm is mandatory. It proves the *verification* is doing the work, not merely "more context".

### 17.3 Run

For each arm × task × model:

1. Fresh clone into `bench/work/<run-id>`.
2. Apply setup patch.
3. Open a fresh session with the task prompt.
4. Force a compaction after every 8 assistant turns, 3 times minimum.
5. Let the agent finish, then run the fixture's `verify` command.
6. Record metrics.

Fixed inputs: same prompt, same model, same temperature (0.2), same max turns (60). Retry policy: 3 attempts, report median.

### 17.4 Metrics per run

| Metric | Source |
|---|---|
| `files_touched` | `ctx.vcs.diff` / `git diff --name-only` |
| `lines_added`, `lines_removed` | same |
| `tokens_input`, `tokens_output` | session message metadata |
| `reads_total` | `access` rows |
| `remember_calls` | tool log; the laziness meter |
| `auto_drawers` | `drawer` rows with `source = 'auto'` |
| `reads_avoided` | `recall` hits on files not read this turn |
| `injections`, `injection_tokens` | metrics table |
| `compactions` | session events |
| `root_cause_correct` | `score.ts`, match against `expected_root_cause` |
| `tests_pass` | verify command exit code |
| `duration_ms` | wall clock |

### 17.5 Headline claim

> With the chest, the agent fixed the same bug with X% fewer files touched and Y% fewer tokens re-read, after the same number of compactions, with no loss of root-cause accuracy.

Do not publish a number you did not measure. Publish the full table, including the arms where the chest lost.

---

## 18. Metrics implementation

Record at every opportunity; the data is already there.

- Injection: tokens (chars/4), dropped count, drawer ids, auto facts included.
- Capture: access rows per tool call, auto facts created, dedupe hits, sweep size at compaction.
- Verification: candidates checked, hashes performed, classify outcomes, milliseconds.
- `remember` usage: calls per 100 tool calls. This is the laziness meter; publish it even when it is embarrassing.
- Recall: query, hits, files already accessed this turn.
- Verify: drawer id, outcome, diff size.
- Guardrail: refusals with reason.
- Turn end: diff name-only + numstat.
- Run end: totals.

`mortin report` renders markdown from the metrics table. `mortin report --json` for machine use.

---

## 19. Guardrails

### 19.1 Assumption budget

Count open `assumed` drawers for the current task. Above `assumptionBudget`:
- `intend_edit` refuses.
- The injection block gains a line: `assumptions over budget (n/8): resolve before editing`.

### 19.2 Patch-size guard

- `intend_edit` refuses when `files.length > patchFileLimit`.
- M4 measures compliance. Report the refusal count honestly.

### 19.3 Hard guard (M4+, optional, off by default)

In the `context` hook: `if (violations) delete event.tools.edit`. Only enable once the soft guard is measured; a hard block that fires wrongly is worse than no guard.

### 19.4 Dead ends

Every failed attempt must be recorded with a reason. The injection always includes the top 3. This is the single highest-value guardrail: it stops the wrapper-on-wrapper loop directly.

---

## 20. Inspector requirements (M5+)

Read-only. Never a writer.

Views:
1. **Chest** — drawers by kind and by source (`auto` / `model`), status badge, stale count, search.
2. **Drawer** — claim, anchor, fingerprint, commit, version history with `why` lines, evidence chain.
3. **Task** — hypothesis, next step, open assumptions, dead ends.
4. **Run** — live metrics: injection tokens, dropped drawers, reads avoided, diff growth, compactions survived.
5. **Compare** — this run vs the last run on the same task, side by side.

Non-requirements: editing code, a file tree, a chat box, tabs, themes. Keep it to these five views.

---

## 21. Testing

Unit (fast, no repo):
- fingerprint stability and sensitivity
- range parsing and re-anchoring
- ranking determinism (same input → same output, byte-identical)
- budget truncation at drawer boundaries
- claim validation (rejects hedged language)
- structural extraction: definition regex, cap of 2 per file, dedupe by `(file, symbol)`
- compaction render: every line maps to a row

Integration (temp git repo per test):
- write → edit → stale flow, evaluated at the next injection
- comment-only and whitespace-only edits do not invalidate
- move + re-anchor keeps `verified`
- `pull` + next injection flips exactly the affected drawers
- `why` chain integrity
- stat cache: touch mtime without changing bytes → no status change
- vault deleted mid-session → `stale`, no throw
- 100 rapid writes to one file → exactly one verification pass at the next injection

System (M4):
- full bench arm runs to completion
- plugin loads in TUI, loads in SDK host, identical injection bytes
- zero-`remember` session still produces a useful chest (M1)
- no child process other than `git` is spawned during a session

Determinism requirement: given the same vault and repo state, injection and compaction output must be byte-identical. Any randomness is a bug.

---

## 22. Pitfalls and the correct action

| Symptom | Likely cause | Correct action |
|---|---|---|
| Injection grows over turns | No cap enforced, or drawer count unbounded | Enforce budget before render; assert in tests |
| Context still fills | Drawer text too verbose | Cap claim length at 160 chars; reject longer |
| Vault goes silently wrong | Semantic updates happening in the background | Only §9.4, only on demand |
| Drawers all go stale at once | Anchoring whole files | Anchor symbols; test with one-function edits |
| Agent ignores the chest | Instruction not in `AGENTS.md`, or injection not first | Injection as the first system part; instructions as rule 1 |
| Agent re-reads anyway | `recall` returns too little or too late | Include touched-file drawers, not just query matches |
| Summary drifts | Someone let the model write it | Deterministic render only |
| Slow on big repos | Hashing every drawer per turn | Stat-then-hash only the candidate set (§9.3); never scan the vault |
| Duplicate drawers | No contradiction check | Check same anchor before insert |
| Chest is empty although the agent worked all session | The design depended on `remember` | Automatic capture (§12.0); run the zero-`remember` test at every milestone |
| `remember` was called 0 times in 20 turns | Expected; capture is doing the work | Judge M1 by drawer count, not by tool-call count |
| Auto facts crowd out real conclusions | No per-file cap or no rank penalty | `maxFactsPerFile`, `autoFactBudget`, `-0.3 * source == auto` |
| `node-gyp` or `better-sqlite3` fails to install | A native module got pulled in | Storage adapter §7.1; CI greps the lockfile for native deps |
| A drawer returns to `verified` after a failed check | An exception was swallowed, or a default status leaked | D23: every error path sets `stale`; unit-test the throwing paths |
| Injection differs between TUI and SDK host | Non-deterministic ordering or a different backend | Byte-identical assertion in CI on the same repo and vault |
| A watcher appears in v1 code | Scope slipped in | Delete the import; `watch/` must stay unimported in v1 |
| Two writers corrupt DB | Inspector wrote | Inspector read-only; single writer in plugin |
| Tests flaky | Wall-clock or ordering dependence | Deterministic tie-breaks; no sleeps in assertions |
| Scope creep | Someone opened a UI before M4 | Re-read §0 rule 5 and §16 |

---

## 23. Verification tests to run before building

Run these first. Each has a fallback so nothing blocks.

### 23.1 Does the `context` hook expose the session id?

Test: register a `context` hook that logs `Object.keys(event)` and any id-like fields.
If absent → derive the current session from the `prompt` hook, and cache it in memory keyed by the most recent admission.
Record the result.

### 23.2 Can a `context` hook remove the native `read` / `grep` tools?

Test: in a `context` hook, run `delete event.tools.read` and `delete event.tools.grep`, log `Object.keys(event.tools)` before and after, then run a task that needs a file read. Confirm the model can only reach `read_code` / `search_code`.
If the tools cannot be removed → Option B in §13.3 is unavailable; fall back to Option A and record the loss of guaranteed capture. Do not silently expose both tool sets, or capture becomes best-effort again.

### 23.3 Does `instructions.entry` survive compaction?

Test: put an entry, force 3 compactions, then `instructions.entry.list`.
If it disappears → keep using `storage`/SQLite and do not depend on instruction entries.

### 23.4 Do free models work inside the SDK host?

Test: `OpenCode.create()` with a trivial plugin, one prompt on a free model, check for `403` / `FreeTierError`.
If rejected → the app requires a paid or local provider; document it in the README and add an Ollama path.

### 23.5 What is the practical size limit of `ctx.storage`?

Test: write 10,000 small keys, read a sample, measure latency.
If slow or capped → SQLite is the store from day one (it already is in this spec), and `ctx.storage` is used only for pointers.

### 23.6 How many compaction messages does the hook receive?

Test: log `event.messages.length` and the tokens.
If it is a slice rather than the full transcript → the deterministic renderer in §11 is the only safe summary; do not try to summarize the transcript.

### 23.7 Which SQLite backend exists in each host?

Test: in the TUI process log `typeof Bun`; in the SDK host log `process.version` and whether `await import("node:sqlite")` resolves. Then open the vault through the adapter (§7.1) in both and write/read one row.
If neither `bun:sqlite` nor `node:sqlite` is available in the host → ship the `sql.js` path and verify persistence across a restart. Record the chosen backend per host in `docs/verification.md`.

---

## 24. Definition of done

The project is done, for portfolio purposes, when all of these are true:

1. M0–M4 complete with acceptance evidence committed.
2. `bun run bench` reproduces the published table on a clean machine.
3. A clean checkout installs with `bun install` and no compiler, no `node-gyp`, no postinstall build.
4. A zero-`remember` session produces a useful chest, with the numbers recorded in `docs/verification.md`.
5. `docs/design.md` explains the tradeoffs and names at least three things that failed.
6. A 60–90 second demo shows: injection, a stale flip, a refusal by the patch guard, and a model swap mid-bug with a small diff.
7. The README opens with the one-sentence thesis and the number, not with screenshots.
8. The plugin runs unchanged in the TUI and in the SDK host.

Optional but valuable: M5 inspector, M6 desktop host, `docs/bench.md` published.

---

## 25. Writing up for the CV

Positioning: **a context-efficient, repository-aware debugging environment with durable, verifiable agent memory.**

Claims to earn by measurement, not to assert:

- Externalised agent findings into a verifiable local store, so knowledge survives compaction, session clears and model switches.
- Made capture structural rather than model-dependent: the plugin owns the read/search tools, so the memory fills itself even when the model records nothing.
- Implemented fingerprint-based staleness detection with git-backed change classification; mechanical invalidation is automatic, semantic re-derivation is on demand and model-in-the-loop.
- Replaced lossy LLM compaction summaries with deterministic summaries built only from verified claims, eliminating summary hallucination.
- Added assumption-budget and patch-size guardrails; measured their effect on unnecessary edits.
- Measured X% reduction in re-read tokens and Y% reduction in files touched across N real bugs, with an ablation isolating the contribution of fingerprint verification.
- Kept the whole system installable with zero native modules and zero background processes, so it runs unchanged in the TUI and in an Electron host.

`docs/design.md` outline: problem → why summaries fail → design → what was measured → what failed → what I'd do differently.

---

## 26. Glossary

| Term | Meaning |
|---|---|
| **Vault** | The SQLite file holding all drawers, versions, accesses, tasks and metrics |
| **Drawer** | One claim plus its anchor, fingerprint and status |
| **Anchor** | file + symbol + line range that a claim is about |
| **Fingerprint** | Hash of the anchored lines; detects change without storing code |
| **Repo drawer** | `task_id IS NULL`; long-lived, shared across tasks and models |
| **Task drawer** | Belongs to one bug; deleted when the task closes |
| **Mechanical update** | Cheap, automatic, always safe: re-hash, re-anchor, update fingerprint |
| **Semantic update** | Expensive, on demand, model-in-the-loop: re-derive the claim |
| **Injection** | The capped, ranked drawer slice appended to the system prompt each call |
| **Snapshot** | The drawer state pinned for the duration of one turn |
| **Auto drawer** | Drawer derived from tool output (`source = auto`), verified by construction |
| **Model drawer** | Drawer written by `remember` (`source = model`), the only place hypotheses live |
| **Capturer** | The component that turns tool results into `access` rows and auto drawers |
| **Sweep** | Folding unswept `access` rows into the chest at compaction time |
| **Stat cache** | In-memory `path → {mtime, size}` map that replaces the watcher |
| **Owned read tool** | `read_code` / `search_code`; the reason capture cannot be skipped |
| **Arm** | One configuration in the benchmark (baseline / nofp / full) |
| **Ablation** | Removing one feature to prove it is doing the work (`nofp`) |

---

## 27. Scope ladder

Cut from the bottom. Never cut from `must`.

### Must — the project is not credible without these (M0–M4)

| Item | Milestone |
|---|---|
| Storage adapter + schema + drawers + versions | M0 |
| Regex anchors, fingerprints, re-anchoring | M0 |
| `remember` / `recall` / `verify` / `why` + CLI | M0 |
| Owned `read_code` / `search_code`, access trace | M1 |
| Structural facts and edit anchors | M1 |
| Ranked, capped injection with the already-read block | M1 |
| Deterministic compaction + sweep | M2 |
| Lazy stat-then-hash staleness + git classification | M3 |
| 6 fixtures × 3 arms, report, `docs/bench.md` | M4 |
| `docs/verification.md` with every acceptance result | all |

### Should — build only if M4 is green and time remains

| Item | Why it can wait |
|---|---|
| Read-only inspector (M5) | Nice evidence, not evidence of the thesis |
| `intend_edit` measured against real sessions | Requires the bench data first anyway |
| Redaction patterns | Only matters on private repos |
| Model-swap demo script | Can be a manual demo in the writeup |

### Later — v1.1+ behind a flag, speed-only

Watcher, git hooks, WASM tree-sitter, vector retrieval, hard tool guard, desktop shell (M6), multi-repo vault.

### Never

Editor, MCP manager, chat UI, code copies in the vault, whole-file anchors, semantic rewriting in the background, a design that fails when `remember` is not called.

### The one rule for cutting

If time runs short, remove the inspector, the guard, the redaction, the desktop shell, and then stop. Removing any `must` row converts the project from "measured system" into "well-argued prototype", and the score drops a full point.

---

## 28. Platform robustness

The two failure points that would otherwise dominate this project are native builds and background processes. v1 removes both by construction. This section is the checklist that keeps them removed.

### 28.1 Windows

| Problem | Handling |
|---|---|
| CRLF checkouts cause false staleness | Normalize `\r\n` → `\n` before hashing (§9.1). Nothing else is normalized |
| Backslash paths break anchors and comparisons | Store every path with forward slashes; convert at the two filesystem boundaries only |
| Long paths (>260 chars) | Use extended-length prefixes on Windows when calling `fs`; never concatenate paths by hand |
| File locked during read (antivirus, editor) | Retry once after a 20 ms delay; then mark `stale`. Never block, never throw |
| Case-insensitive filesystem | Compare paths case-insensitively on Windows only, via one helper |
| `git` missing from PATH | Degrade: hash-only verification, no hunk classification. Log `metric(git_missing)`. State it in the README |

### 28.2 Native dependencies

- Banned in v1: `better-sqlite3`, `tree-sitter` and every grammar, `chokidar`'s optional fsevents wrapper, `sharp`, `canvas`.
- Allowed: `bun:sqlite` / `node:sqlite` (built in), `sql.js` (WASM), Node's `crypto`, `fs`, `child_process`.
- CI must fail if the lockfile gains a package with an `install` script or a `binding.gyp`. Add that check to M0.
- Hashing uses `node:crypto` (`createHash("sha256")`). Do not add a hashing dependency.

### 28.3 No background processes

- No daemon, no worker thread, no interval timer, no fs.watch, no git hook installation in v1.
- The only child process is `git`, spawned synchronously and only from `classify` (§9.5) and the meter.
- A session must shut down cleanly with `SIGKILL`; anything that needs a graceful shutdown to stay correct is a design bug.
- In-memory state (stat cache, current task, turn id) is disposable. If it is lost, the next injection rebuilds it from the database.

### 28.4 Why lazy hashing removes the watcher race

A watcher answers "what changed?" continuously, and can be wrong in both directions: it can miss events, and it can fire before a write completes. Lazy hashing asks a narrower question at a safe moment: "is this anchor's text still the bytes I recorded?" It is answered from the file itself, on the turn boundary, so there is no window between detection and use. The cost is paid only for drawers that could enter the budget.

The one rule that makes it safe: **hash after reading, cache the stat after the read succeeds, and treat every failure as `stale`.** Under those three rules, a race can only cost an extra verification, never a false `verified`.

### 28.5 Hosts

| Host | Runtime | Storage | Native risk |
|---|---|---|---|
| TUI | Bun | `bun:sqlite` | none |
| SDK (desktop, M6) | Node in Electron | `node:sqlite` or `sql.js` | none, if the adapter holds |
| CLI / bench | Bun | `bun:sqlite` | none |

The plugin imports only `@opencode/plugin` types at build time and nothing from `@opencode/sdk` or `@opencode/client` at runtime. If it needs something only one host provides, it takes it from `ctx`, not from the environment.
