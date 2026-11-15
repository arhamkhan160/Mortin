# Mortin — Project Brief

A context-chest for AI coding agents.

Status: design notes. Nothing built yet.
Purpose: use this document to define the architecture and start the project.

> **Read `MORTIN-SPEC.md` first; it is the build document and it supersedes this brief where they disagree.**
> Three positions in this brief were deliberately changed in spec v1.1, to remove the failure points that decide whether the project ships:
>
> 1. **No file watcher and no git hooks in v1.** Staleness is detected lazily, by stat-then-hash on the candidate drawers at injection time. Watchers race; lazy hashing cannot.
> 2. **No native modules in v1.** No native tree-sitter, no `better-sqlite3`. Anchors are regex-based, storage goes through a small adapter (`bun:sqlite` / `node:sqlite` / `sql.js`).
> 3. **`remember` is not load-bearing.** The plugin owns the read/search tools, so access and structural facts are captured automatically. A session where the model records nothing still produces a useful chest.
>
> Everything below remains valid as *motivation*: the problem, the chest metaphor, the pointer-plus-fingerprint model, the deterministic compaction, and the benchmark.

---

## 1. The problem, in one paragraph

When an AI agent debugs a large codebase, it has to load a lot of code into its context window. As the session grows, the window fills up and the tool compresses (compacts) the conversation into a short summary. That summary is lossy and unattributed. The model loses track of what it actually verified, re-reads the same files, and starts guessing. Its earlier wrong guesses survive the compression as if they were facts. The result is hallucination, and a four-line fix turns into an edit across a dozen files.

The real problem is not that the model is weak. It is that **the agent's knowledge lives inside a conversation that gets thrown away.**

---

## 2. The core idea

Think of a chest of drawers.

- **The chest** is a permanent store on disk.
- **A drawer** holds one finding: "the designer dashboard only shows orders with status `PAID`", plus where that came from.
- **The desk** is the context window. You pull out the drawers you need, work with them, put back the updated contents, and close them.
- The desk is cleared every turn. The chest is not.

One chest per repo. Not one per change. The drawers stay up to date because the system updates them, not because the model remembers.

**One rule that makes this work:** the chest does not store copies of code. It stores findings plus a pointer (file, lines, fingerprint). The code on disk is always the truth. Nothing can drift out of sync, because nothing was copied.

---

## 3. What a drawer contains

```json
{
  "id": "d-0042",
  "claim": "Designer dashboard only shows orders with status PAID",
  "anchor": {
    "file": "src/designer/designer.service.ts",
    "symbol": "listOrders",
    "lines": [142, 148]
  },
  "fingerprint": "8f3a1c9d",
  "commit": "8f3a1c9",
  "status": "verified",
  "kind": "repo",
  "dependsOn": ["d-0011"],
  "history": [
    { "version": 1, "at": "8f3a1c9", "why": "traced from /api/orders" }
  ]
}
```

Two kinds of drawers:

| Kind | Lives for | Examples |
|---|---|---|
| **Repo drawer** | forever, until the code changes | where order status is set, how auth works, this file is a trap |
| **Task drawer** | one bug only | current theory, what was tried and ruled out, next step |

Repo drawers are reused by every task and every model. Task drawers are thrown away when the bug is fixed, so the next bug does not inherit the last bug's guesses.

Status values: `verified` (proven by reading code), `assumed` (a guess), `stale` (the code changed), `suspect` (its parent was refuted).

---

## 4. How staleness is handled

**Detection is free and continuous. Thinking is lazy.**

Two different kinds of update:

| Kind | Example | When |
|---|---|---|
| **Mechanical** | mark drawer `stale`; re-anchor a function that moved from line 142 to 151; record new fingerprint | immediately, on file change, no model call |
| **Semantic** | "this function now behaves differently, so the old conclusion is wrong" | only when someone opens the drawer, with the model present |

Semantic updates are never done silently. Writing new conclusions while the model is not looking is how you get confidently wrong memory.

When a drawer is opened:

1. Hash the anchored lines now.
2. Same hash → use the drawer.
3. Different hash → ask git what changed in that range.
   - comments / formatting / whitespace only → refresh fingerprint, keep the drawer
   - symbol body changed → mark stale, re-read, re-derive, add a new version
   - symbol moved but body identical → re-anchor, keep the drawer
   - symbol deleted → retire the drawer

Git rules:
- **Git holds the code history.** Do not build a second version store of source code.
- Drawers store a fingerprint, not text.
- Fingerprints cover uncommitted edits, which git does not see. Git covers committed history, which a watcher cannot see. You need both.
- If the repo is not git, store only the anchored lines (a few lines per drawer), never whole files.

---

## 5. Where the memory lives

Two stores, and they must not be confused:

| Store | Contents | Survives | Dies with |
|---|---|---|---|
| **Vault** (source of truth) | drawers + fingerprints + task state | `/clear`, model switch, restart, new session | nothing (except explicit delete) |
| **Session view** | a rendered, sliced projection of the vault | compaction | the session |

If you invert these — make the session view the only copy — clearing a session wipes the memory. That is the exact bug being fixed.

---

## 6. How it plugs into OpenCode

OpenCode is the agent. It already talks to the model, runs tools, and edits files. The project is an **add-on**, not a new agent and not a wrapper around the CLI.

OpenCode V2 exposes the exact hooks needed. All of these live in the *server*, so the same add-on works inside normal OpenCode and inside a custom app.

| Need | OpenCode primitive |
|---|---|
| Add the drawer slice before every model call | `ctx.session.hook("context", event)` — runs for the agent loop, including tool continuations |
| Write the compaction summary yourself | `ctx.session.hook("compaction", event)` → set `event.result = { summary }` and the model call is skipped |
| Durable keyed context that survives compaction | `ctx.session.instructions.entry.put({ sessionID, key, value })` |
| Permanent storage | `ctx.storage.get / set / scan` (JSON, plugin-scoped) |
| Register remember / recall / verify tools | `ctx.tool.transform(editor => editor.add(...))` |
| Read diffs, for staleness and for metrics | `ctx.vcs.diff({ mode: "working" })`, `ctx.vcs.status()` |
| Cheap side calls without polluting session history | `ctx.experimental.generate.text(...)` |
| Observe file changes and tool events | `ctx.event.subscribe({ types: [...] })` |
| Force a compaction | `ctx.session.compact({ sessionID })` |

Host options:

- **Normal OpenCode** — drop the plugin in `.opencode/plugins/`. Zero app needed. Best for development and for the first benchmark.
- **SDK host** — `@opencode/sdk`, `OpenCode.create({ plugins: [...] })`. Runs OpenCode in-process, in memory, no network port. This is the base for the desktop app.
- **Client** — `@opencode/client` + `Service.ensure()` if a separate process is needed.

Because the core is a plugin, both deployment modes share the same code. **This is the decision that de-risks the project.**

### Note on models

Free OpenCode models are free **inside OpenCode**. They are not a free public API: the docs state that free-tier chat models require OpenCode, and third-party direct calls are rejected. Using the models through OpenCode, or through the SDK host that runs OpenCode, is the supported path. OpenCode Go ($10/month) allows other clients with a real API key. Several free models retain or train on request data — do not feed them private code.

---

## 7. Features already decided

1. Permanent local chest of drawers, one per repo.
2. Drawers store claims plus pointers and fingerprints, never code copies.
3. Status on every drawer: verified / assumed / stale / suspect.
4. Two lifetimes: repo drawers and task drawers.
5. **Automatic** injection of a drawer slice before each model call.
6. The system writes the compaction summary itself, from verified drawers.
7. File watcher detects changes and marks drawers stale (cheap, silent).
8. Semantic re-derivation happens on demand, when a drawer is opened.
9. Git provides the change analysis; no second version store.
10. Drawer history with a "why" line per revision.
11. The desktop app is an **inspector**, not an editor.
12. Development and benchmarking happen with no UI at all.

---

## 8. Changes I recommend (and why)

These are corrections to earlier assumptions. Each one removes a failure mode.

| Change | Why |
|---|---|
| The chest is on disk, not the context window | A model has no memory between turns. Anything stored in the window is lost when it is cleared. |
| Store pointers, not code | A second copy of source creates two sources of truth. One of them will be wrong. |
| Split mechanical from semantic updates | Marking stale is free and safe. Re-deriving costs tokens and can be wrong. Do not mix them. |
| Detect eagerly, think lazily | Keeps cost near zero while staying correct. |
| The trigger lives in the background service, not the editor | Otherwise drawers only stay fresh in your app. Any other editor or a `git pull` silently breaks them. |
| Never depend on app shutdown | Crashes and force-quits skip shutdown hooks. Reconcile on open and on task start instead. |
| Pin a snapshot per turn | If a drawer updates mid-turn the model gets an inconsistent picture. Updates land for the next turn. |
| Cap the injection budget | The context hook runs on every continuation. Unbounded injection recreates the original problem. Start at ~1–1.5k tokens. |
| Separate "what was read" from "what was concluded" | Reads are facts and can be recorded automatically. Conclusions are beliefs and need a status. Mixing them destroys verification. |
| Do not reimplement the agent loop | That is the wrapper trap from the original debugging conversation. Use OpenCode's hooks. |

---

## 9. Features worth adding

### Strong additions (build early, they carry the demo)

1. **Dead-ends memory.** A dedicated drawer type for "tried X, it failed, don't retry." This attacks wrappers-on-wrappers directly, because the agent stops re-attempting the same fix.
2. **Assumption budget.** Count open `assumed` drawers. Above a threshold, block edits and require verification first. Directly implements "do not claim a fix works without evidence."
3. **Patch-size guard.** Before applying an edit, compare the intended diff against the reported bug size. A small bug touching more than N files triggers a required written justification. This is the "5 lines, not 200" rule as software.
4. **Contradiction detector.** If two drawers make incompatible claims about the same symbol, flag both and force resolution before the model continues.
5. **Model-swap handoff.** A button that continues the same bug with a different model, using only the drawers. If the new model does not re-read the repo, the goal is proven. This is the single best demo.
6. **Onboarding pass.** One background pass per repo that writes a handful of architecture drawers: entry points, request path, auth, data models, build and test commands. Solves "the first read of the whole codebase costs the most context."
7. **`/why` command.** For any claim, print its evidence chain: claim → file:line → fingerprint → commit → who derived it and when.
8. **Recall hit-rate metric.** Count how often a drawer satisfied a need without a file read. That number is the redundancy removed, measured.

### Later

9. **Markdown drawers.** Index docs the same way: claims plus pointers, so a long README does not have to be loaded whole.
10. **Re-plan checkpoint.** After N compactions, force the model to restate the plan using only drawers, then diff it against the previous plan. Surfaces drift early.
11. **Coverage map.** Show which files have drawers and which the agent touched blind. Reveals gaps before they cause a wrong fix.
12. **Confidence decay.** Old `assumed` drawers lose confidence over time and get re-checked first.
13. **Redaction layer.** Strip secrets and identifiers before content leaves the machine, for when free or cloud models are in use.
14. **Local-model mode.** Ollama backend for private repos. Also makes the benchmark credible because results do not depend on the free tier.
15. **Multi-session safety.** Drawers are append-only with revisions, so two sessions cannot corrupt each other.

### Explicitly do not build

- A code editor. You need an inspector.
- Your own copy of source history. Git has it.
- Your own agent loop. OpenCode has it.
- Your own vector database on day one. Ripgrep, symbols and git will carry v1.
- A wrapper that shells out to `opencode run` and parses text.

---

## 10. Architecture sketch

```
                    ┌──────────────────────────────┐
                    │  Desktop app (inspector)     │
                    │  drawer list, stale badges,  │
                    │  evidence chain, metrics     │
                    └───────────────┬──────────────┘
                                    │ reads
┌───────────────────────────────────▼────────────────────────────────┐
│  OpenCode server  (or @opencode/sdk host inside the desktop app)   │
│                                                                    │
│   session.hook("context")  ──► inject drawer slice (capped)        │
│   session.hook("compaction") ─► write grounded summary             │
│   tools: remember / recall / verify / why / dead_end               │
│                                                                    │
│   ┌──────────────── Mortin plugin ─────────────────────────────┐   │
│   │  Injector      ranks and slices drawers per turn           │   │
│   │  Compactor     builds the summary from verified drawers    │   │
│   │  Verifier      fingerprints, staleness, re-derivation      │   │
│   │  Watcher       file events + git hooks → mark stale        │   │
│   │  Meter         tokens, reads avoided, files touched, diff  │   │
│   └───────────────────────────┬────────────────────────────────┘   │
└───────────────────────────────┼────────────────────────────────────┘
                                │
                    ┌───────────▼────────────┐        ┌──────────────┐
                    │  Vault (SQLite)        │        │  Git         │
                    │  drawers, fingerprints │        │  code history│
                    │  versions, task state  │        │  diffs       │
                    └────────────────────────┘        └──────────────┘
```

Rules of the layout:

- The **vault** is the only source of truth.
- The **plugin** is the only writer.
- The **app** only reads (plus explicit user actions like deleting a drawer).
- **Git** is the only code history. The vault only points at it.

---

## 11. Suggested stack

| Part | Choice | Note |
|---|---|---|
| Language | TypeScript | matches the OpenCode plugin and SDK APIs |
| Core | OpenCode plugin | works in the TUI and in the SDK host |
| Storage | SQLite (`better-sqlite3`) | start with `ctx.storage` if simpler, move to SQLite when queries grow |
| Parsing / symbols | tree-sitter (+ LSP later) | symbol ranges and re-anchoring |
| Search | ripgrep | fast, already on the machine |
| Change analysis | git CLI via `ctx.vcs` | no second version store |
| File watching | chokidar + git hooks | debounce, ignore build dirs |
| Inspector UI | React + TypeScript | |
| Desktop shell | Electron | because `@opencode/sdk` is Node. Tauri would need a Node sidecar. |

---

## 12. How to prove it

The project earns credit only if it is measured. Build the measurement in from day one — `ctx.vcs.diff` and token counts are already available, so this is nearly free.

Benchmark: one repo, one real bug with a known root cause, one model. Force the session through three compactions.

Record per run:

| Metric | Why |
|---|---|
| Files touched in the final diff | the "4 lines vs 12 files" number |
| Lines changed | same |
| Tokens spent re-reading files already read | the redundancy number |
| Reads avoided by `recall` | the value of the chest |
| Compactions survived | the stress condition |
| Root cause still correct after compaction | the accuracy number |

Run it twice: chest off, chest on. Then run it a third time swapping models mid-task.

The headline claim you are aiming for:

> With the chest, the agent fixed the same bug with X% fewer files touched and Y% fewer tokens re-read, after the same number of compactions.

Only publish numbers you actually measured.

---

## 13. Build order

| Milestone | Deliverable | Done when |
|---|---|---|
| M0 | Vault + `remember` / `recall` / `verify` tools, no hooks | a drawer can be written and read back across sessions |
| M1 | `context` hook with a capped ranked slice | injection works, budget is logged |
| M2 | `compaction` hook writing a grounded summary | three forced compactions lose no verified fact |
| M3 | Watcher + fingerprints + git diff + on-demand re-derivation | an edited file flips exactly one drawer to stale |
| M4 | Meter + eval harness + baseline numbers | the headline number exists |
| M5 | Inspector UI | you can see drawers, statuses and evidence chains |
| M6 | SDK host + desktop shell | same plugin runs inside the app |

Stop and reassess after M4. If the numbers are not there, the UI will not save the project.

---

## 14. Risks

| Risk | Mitigation |
|---|---|
| Injection silently refills the context | hard token cap, log every injection, alert when dropped % is high |
| Wrong conclusions get written back | status field; semantic updates only with the model present; drawer history allows rollback |
| Drawers become too many to rank well | scope by task and by current file/symbol; retire aggressively |
| Free models change or disappear | model is configuration; keep an Ollama path |
| Free models train on your data | redaction layer, local mode for private repos |
| Building the UI first | M0–M4 have no UI by design |
| Re-implementing what OpenCode already does | plugin only, hooks only |

---

## 15. Open questions to verify before building

1. Does the `context` hook event expose `sessionID`? Needed for task scoping.
2. Does the plugin event stream include tool outputs, or only tool lifecycle? Determines how much can be recorded automatically.
3. Does `instructions.entry` survive compaction in practice? Test with three forced compactions.
4. Does the free model tier work when the plugin runs inside the SDK host? Test one session.
5. What is the practical size limit of `ctx.storage`? Decides when SQLite becomes necessary.
6. Does the compaction hook receive enough of the transcript to ground a summary, or only a slice?

---

## 16. CV positioning

Position it as: **a context-efficient, repository-aware debugging environment with durable agent memory.**

Not as "another AI coding assistant."

Bullets to earn, not to claim:

- Built an OpenCode plugin that externalises agent findings into a verifiable local store, so knowledge survives compaction, session clears and model switches.
- Implemented fingerprint-based staleness detection with git-backed change analysis; mechanical invalidation is automatic, semantic re-derivation is on demand.
- Replaced lossy compaction summaries with grounded summaries built only from verified claims.
- Added guardrails for assumption count and patch size, reducing unnecessary edits on small bugs.
- Measured and reported X% reduction in re-read tokens and Y% reduction in files touched, across a benchmark of N real bugs.

---

## 17. One-line summary

> Git remembers the code. The chest remembers what the agent concluded and where it came from. The diff decides whether the change matters.

The desk gets cleared. The chest does not.

That is the whole project.
