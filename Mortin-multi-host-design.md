# Mortin for every coding agent: multi-host design

Goal: make Mortin a general-purpose verified-memory layer that works with Claude Code, Codex, Gemini CLI, Copilot and any MCP client, not only OpenCode.

> **Short version:** Mortin's *knowledge* (vault, verification, ranking, rendering) is host-independent already. What is OpenCode-specific is how it *watches and speaks*. Other hosts offer different powers, so we split Mortin into a **host-independent core** and **thin per-host adapters**, and define **capability tiers** for what Mortin can guarantee on each host.

Docs for these hosts change quickly. This was researched in December 2026. Items marked **(?)** are inferred or not confirmed in the docs I read. Verify them with `mortin doctor` (section 8) before relying on them.

---

## 1. Recap: what Mortin is

A local memory for coding agents. It records what the agent read as **drawers** (claim, file, line range, fingerprint, status; never source), re-checks them against the file on disk before reuse, injects a budgeted **chest** of verified drawers into the model's context, and replaces the model-written compaction summary with a deterministic one rendered from rows. The thesis is: capture automatically, store pointers, re-derive anything that could have changed.

Status: built and tested for OpenCode (M0 to M4). **Benefit not yet measured:** all 18 bench cells are rehearsals.

## 2. Why the OpenCode design does not port as is

The OpenCode plugin relies on three host powers:

1. **Own the read tools.** It removes native `read` and `grep` in the `context` hook so every read goes through `read_code`.
2. **Rewrite the system prompt on every model call.** The chest is rebuilt each call.
3. **Write the compaction result.** The `compaction` hook gives a writable `result`.

Other hosts expose different seams. Hooks are widely available, but they mostly let you *observe* tools and *add* context. They do not let you rewrite the prompt or the summary. Section 3 shows what each host allows.

## 3. What each host lets us do

| Capability | OpenCode | Claude Code | Codex CLI | Gemini CLI | Copilot CLI |
|---|---|---|---|---|---|
| Observe tool calls and results | plugin hooks | `PostToolUse` (all tools) | `PostToolUse` for Bash, `exec_command`, `apply_patch`, MCP tools. A file-read tool is **not listed** | `AfterTool` with `tool_response` | `postToolUse` |
| Inject context | `context` hook rewrites system | `additionalContext` on `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` | `SessionStart`, `BeforeAgent` (this turn), `AfterTool` | `sessionStart` (`additionalContext`), `userPromptTransformed` (rewrites model-facing prompt), `postToolUse` |
| Block or rewrite a tool call | yes | `PreToolUse` deny, `updatedInput` | `PreToolUse` deny, `updatedInput` | `BeforeTool` deny or rewrite `tool_input` | `preToolUse` allow, deny, modify |
| Hide a built-in tool from the model | yes | **yes**: a deny rule with a bare tool name removes it from context; also `--disallowedTools` | not documented | `BeforeToolSelection` `allowedFunctionNames` whitelist **(?** docs do not say built-ins can be hidden) | not documented |
| Compaction | writable result | `PreCompact` can **block** or add instructions for the summary (stdout). `PostCompact` observe-only. `SessionStart` matcher `compact` can re-inject | `PreCompact` can stop it. `PostCompact`. `SessionStart` with `source: compact` | `PreCompress` **advisory only**, cannot inject | `preCompact` notification only |
| Hooks can call MCP tools | n/a | yes (`mcp_tool` handler) | yes (MCP tool hooks) | extensions bundle hooks and MCP | MCP supported |
| Session id | `sessionID` | `session_id`, `transcript_path` | `session_id`, `transcript_path` (may be null) | **(?)** not confirmed | `sessionId` |
| Config notes | plugin | `.claude/settings.json` | hooks must be reviewed and trusted. Docs call tool hooks "a useful guardrail, not a complete enforcement boundary" | hooks on by default since v0.26.0 | repo `.github/hooks/*.json`. Also reads `.claude/settings.json` in the CLI. Cloud agent supports a subset |

Other notes:

- **VS Code and IDE Copilot:** the hooks reference does not document them. A third-party tool lists VS Code Copilot as MCP-only. Treat it as Tier 0 until confirmed.
- **Event names:** Copilot accepts camelCase or PascalCase hook names, which makes some configs shareable with Claude Code.
- A public write-up argues hooks are "remarkably standardized" across Claude Code, Codex and Cursor. That matches this table: the lifecycle shape is common, the powers are not.

## 4. Capability tiers

| Tier | What the host gives us | What Mortin can guarantee | Hosts today |
|---|---|---|---|
| **T0** | MCP tools only | Nothing automatic. The model must call `mortin_*` tools. Verification on demand | VS Code Copilot **(?)**, any plain MCP client |
| **T1** | Hooks: observe tools, inject context | **Automatic capture** of reads, edits and shell commands (shell reads via a command classifier). Verified chest injected at session start and per prompt. Memory survives compaction because the vault is outside the host | Codex, Gemini CLI, Copilot CLI |
| **T2** | T1 plus hide native tools | **Guaranteed file-read capture** through owned `read_code` and `search_code`. Shell reads still need the classifier | Claude Code, OpenCode. Gemini CLI possible **(?)** |
| **T3** | T2 plus writable compaction result | Deterministic summary replaces the model summary | OpenCode only |

`mortin doctor` detects the tier on each host and records it (section 8).

```mermaid
flowchart TD
  A["mortin doctor at host start"] --> B{"hooks available and trusted?"}
  B -->|no| T0["Tier 0: MCP tools only<br/>no automatic capture"]
  B -->|yes| C["Tier 1: passive capture and injection"]
  C --> D{"can hide native read and grep?"}
  D -->|no| T1["Stay Tier 1<br/>shell and read classifier"]
  D -->|yes| T2["Tier 2: owned read tools<br/>guaranteed file-read capture"]
  T2 --> E{"can write the compaction result?"}
  E -->|yes| T3["Tier 3: deterministic summary<br/>OpenCode today"]
  E -->|no| T2b["Stay Tier 2<br/>resync chest after compaction"]
```

## 5. Architecture

Dashed coral boxes are new for multi-host. Solid boxes exist today.

```mermaid
flowchart TB
  subgraph Hosts["Agent hosts"]
    OC["OpenCode"]
    CC["Claude Code"]
    CX["Codex CLI"]
    GM["Gemini CLI"]
    CP["Copilot CLI"]
    MC["Any MCP client"]
  end
  subgraph Adapters["Thin adapters, one per host"]
    PL["Host plugin<br/>OpenCode API"]
    HK["Hook adapter<br/>mortin hook, event in and out"]:::new
    MS["MCP server<br/>mortin mcp, stdio tools"]:::new
    ST["Setup and doctor<br/>configs, capability probe"]:::new
  end
  subgraph Core["Mortin core, host-independent"]
    NR["Event normalizer<br/>common events"]:::new
    VF["Verify<br/>stat, hash, classify"]
    CH["Chest builder<br/>full and delta"]:::new
    SM["Summary renderer<br/>rows only"]
  end
  VT[("Shared vault .mortin/vault.db<br/>SQLite WAL, many agents write")]

  OC --> PL
  CC --> HK
  CX --> HK
  GM --> HK
  CP --> HK
  CC --> MS
  CX --> MS
  GM --> MS
  CP --> MS
  MC --> MS
  PL --> NR
  HK --> NR
  MS --> NR
  NR --> VT
  VT --> VF
  VF --> CH
  VT --> SM
  CH --> HK
  CH --> MS
  ST -.-> HK
  ST -.-> MS

  classDef new fill:#FAECE7,stroke:#993C1D,stroke-dasharray:5 3,color:#4A1B0C
```

Entry points (all one Node-first package, no native modules, so installs stay simple on Windows):

- `mortin hook --host <name> --event <name>`: reads the host's JSON on stdin, writes the host's JSON on stdout.
- `mortin mcp`: stdio MCP server with `mortin_read`, `mortin_search`, `mortin_recall`, `mortin_verify`, `mortin_why`, `mortin_remember`, `mortin_dead_end`.
- `mortin setup --agent <name>`: writes the host config and shows a diff first.
- `mortin doctor`: probes capabilities and reports the tier.

## 6. Canonical event model

Adapters translate each host's events into a small common set. The core never sees host names.

| Canonical event | Claude Code | Codex | Gemini CLI | Copilot CLI |
|---|---|---|---|---|
| `session.start` (source) | `SessionStart` | `SessionStart` | `SessionStart` | `sessionStart` |
| `prompt.submit` | `UserPromptSubmit` | `UserPromptSubmit` | `BeforeAgent` | `userPromptSubmitted` |
| `tool.pre` | `PreToolUse` | `PreToolUse` | `BeforeTool` | `preToolUse` |
| `tool.post` | `PostToolUse` | `PostToolUse` | `AfterTool` | `postToolUse` |
| `compact.pre` | `PreCompact` | `PreCompact` | `PreCompress` | `preCompact` |
| `compact.post` | `PostCompact`, `SessionStart` (compact) | `PostCompact`, `SessionStart` (compact) | none | none |
| `session.end` | `SessionEnd` | `SessionEnd` | `SessionEnd` | `sessionEnd` |

Tool calls are normalized by name and payload:

| Canonical tool event | Examples |
|---|---|
| `ReadFile(path, range)` | Claude `Read`, Gemini `read_file`, Mortin's own `mortin_read` |
| `Search(pattern)` | `Grep`, `Glob`, `search_code` |
| `Edit(path)` | `Edit`, `Write`, `apply_patch`. The VCS diff stays the source of truth |
| `Exec(cmd, exit)` | Bash, shell, `exec_command`. A classifier turns `cat`, `sed -n`, `head`, `tail`, `rg`, `grep` and `git show` into read rows, and test runs into observation rows |

Exact tool names vary by host and version. Verify them per host with recorded payloads (test C1).

## 7. Design changes that matter

### 7.1 Injection channel: full chest on resync, delta per turn

OpenCode rewrites the system prompt each call, so a rebuilt chest costs nothing extra. Hooks usually **add** context to the conversation. **(?)** Each addition probably stays in history. If we inject the full chest every turn, tokens accumulate.

Design: build a **full chest** on `session.start` (startup, resume, clear, compact) and a **delta chest** on `prompt.submit` that carries only new, changed, newly stale or dropped drawers. A per-session `injected` ledger in the vault records what the host has already seen (`session_id`, drawer id, fingerprint, status). This replaces the earlier "cache-stable layout" idea (A5).

```mermaid
sequenceDiagram
  participant H as Host (example Claude Code)
  participant A as Mortin hook adapter
  participant V as Vault
  participant M as Model

  H->>A: SessionStart (startup, resume, clear, compact)
  A->>V: verify candidates, build full chest
  A-->>H: additionalContext = full chest
  H->>A: UserPromptSubmit
  A->>V: pin user constraints, verify, build delta
  A-->>H: additionalContext = delta only
  H->>M: model call
  M->>H: Read or Bash cat
  H->>A: PostToolUse
  A->>V: access row and structural drawers, hash from disk
  H->>A: PreCompact
  A-->>H: instructions to keep pinned items
  H->>A: SessionStart with source compact
  A->>V: reset injected ledger, build full chest
  A-->>H: additionalContext = full chest
```

### 7.2 Compaction: survive by construction, own only where allowed

Mortin's memory lives outside the host, so it survives any host's compaction. After compaction, the adapter re-injects the full chest (`SessionStart` with `source: compact` on Claude Code and Codex; the next `prompt.submit` on Gemini and Copilot). On Claude Code, `PreCompact` stdout can also steer the host's summary ("keep these file ranges and the user's constraints"). Replacing the summary body is **Tier 3 only**, which means OpenCode.

### 7.3 Capture without owned tools

- Where tools cannot be hidden, capture is **passive**: on `tool.post`, hash the anchored range **from disk at hook time**, and use `tool_response` only as a cross-check.
- Shell reads need the classifier. On Codex this matters most, because a file-read tool is not listed among covered tools **(?)**.
- Audit with a **capture-coverage** metric: reads visible in the host transcript divided by access rows written. Claude Code and Codex provide `transcript_path` (Codex: may be null).

### 7.4 Latency: every hook may be a new process

OpenCode's plugin is in-process. A command hook starts a process per event. Budget: cold-start p95 under a target we set after measuring (suggest 150 ms), and a 20 ms hot verification budget as today. Options, in order:

1. Keep the zero-daemon rule. Keep the CLI tiny: `node:sqlite`, no heavy imports, optionally a single-file executable.
2. Where the host supports `mcp_tool` hooks (Claude Code, Codex), call the already running Mortin MCP server instead of spawning a process.
3. Opt-in local server for latency-sensitive setups.

### 7.5 Many agents, one vault

- SQLite WAL mode plus a busy timeout for the native backends. `sql.js` fallback needs a lock or must be disabled for multi-writer use.
- Every row records `host`, `agent` and `session_id`. Provenance joins the evidence grade: a claim written by one agent is shown as such to another.
- Handoff comes for free: a drawer verified by fingerprint is valid in any host. Summaries already contain no session id.

### 7.6 Security: the injection channel is trusted by the model

Context added through hooks is high-trust. Treat vault text as untrusted: strip control sequences, cap lengths, tag provenance, never inject raw file text. This was a "nice to have" in the single-host design and is now **P0**. Config writes are a supply-chain surface: `mortin setup` must show a diff and ask. Codex requires hook review and trust, so setup should say so.

### 7.7 Per-host instructions

`mortin setup` also adds a short snippet to the host's instruction file (`CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, Copilot instructions) that tells the model how to read the chest flags (`verified`, `stale`, `suspect`) and to call `mortin_recall` before re-reading. This is a nudge, never load-bearing.

## 8. `mortin doctor`: capability probe

Replaces the earlier "startup capability probe". At install and on host start it checks, per host: hooks present and trusted; which events fire; whether `tool_response`, `session_id` and `transcript_path` are present; whether `additionalContext` reaches the model; whether native read/grep can be hidden; whether compaction events exist. It records the result as `host_capabilities`, picks the tier (section 4), and records `degraded_mode` when something fails. This turns every **(?)** above into a measured fact.

## 9. Updated list of additions

| ID | Addition | Status in multi-host design |
|---|---|---|
| A1 | Intent pin (verbatim user constraints) | Easier: `prompt.submit` exists on every host. High priority |
| A2 | Shell and test capture | **Now core** to Tier 1 |
| A3 | Staleness graph, evidence grade | Unchanged. Grade gains author provenance |
| A4 | Redundant-read meter | Unchanged. First thing to build |
| A5 | Cache-stable layout | **Replaced** by H2 delta chest |
| A6 | Startup probe | **Replaced** by H5 `mortin doctor` |
| A7 | Replay and live eval | Unchanged, now per host |
| H1 | Event normalizer and adapter contract | New. Foundation |
| H2 | Delta chest and `injected` ledger | New |
| H3 | Adapters: Claude Code, Codex, Gemini CLI, Copilot CLI, plus MCP server | New |
| H4 | `mortin setup` (config generator with diff) | New |
| H5 | `mortin doctor` (capability probe, tier select) | New |
| H6 | Provenance columns (host, agent, session) and WAL | New |

## 10. Tests specific to multi-host

Earlier core tests T1 to T9 stay as they are. Add:

| ID | Area | What it proves | Cadence |
|---|---|---|---|
| C1 | Golden payload fixtures | Record real hook stdin per host and version. Replay into the adapter. Assert normalized events and stdout schema. Cheap, deterministic | Every commit |
| C2 | Headless host canary | Run each CLI in non-interactive mode with a scripted prompt that reads, edits and compacts. Assert access rows, injection present, tier detected. Pin host versions. Verify flags per version | Nightly or weekly |
| C3 | Capture-coverage audit | Compare host transcript with access rows. Report coverage per host | Nightly |
| C4 | Cross-host handoff | Write a drawer in host A, read it in host B, edit the file in host C, expect `stale` | Nightly |
| C5 | Delta-chest correctness | Property test: full chest equals the sum of deltas. No duplicate injection. Resync after compact | Every commit |
| C6 | Hook latency | Cold-start p95 per host, as a ratio to a calibration loop | Every commit (lite) |
| C7 | Injection safety per channel | Planted instruction-like text never reaches the host unflagged | Every commit |
| C8 | Concurrency | Two hosts write one vault under WAL. Kill during write. Windows locks | Nightly |
| C9 | Doctor honesty | Simulate hosts that lack each capability. `mortin doctor` must report the lower tier | Every commit |

## 11. Suggested roadmap

| Phase | Work | Gate |
|---|---|---|
| 1 | Extract the core and the normalizer from the OpenCode plugin. **No behaviour change.** Existing tests (96 Node, 94 Bun) must still pass. Add A4 meter | Tests green |
| 2 | **Claude Code adapter first** (best documented, hooks cover all tools, tools can be hidden, so Tier 2), plus the MCP server, `setup`, `doctor`, delta chest | C1 to C6 pass |
| 3 | **Measurement gate:** run the live A/B (T8) on Claude Code with arms `default-compaction`, `masking`, `full`, `nofp` | Decide whether the idea pays off before building more adapters |
| 4 | Codex, Gemini CLI, Copilot CLI adapters (Tier 1) using the same fixtures. Copilot CLI may reuse the Claude Code config because it reads `.claude/settings.json` | C1 to C4 per host |
| 5 | Tier 0 MCP-only clients, polish, docs | n/a |

## 12. Risks and open questions

- **Crowded space.** Several tools already do cross-agent memory through hooks and MCP: agentmemory (12 hooks for Claude Code, 6 for Codex, MCP for others), memorix, ai-memory, MemoryBridge. Cross-agent memory alone is not our edge. **Our differentiator is verified freshness and deterministic summaries.** Keep that central and do not market it as "yet another memory server".
- **Unproven thesis.** Going multi-host does not answer whether Mortin helps. Do the measurement gate (phase 3) before building every adapter.
- **Fast-moving host APIs.** Keep adapters thin, pin versions, and rely on C1 and C2 to notice drift.
- **Open questions (?):** whether hook-injected context persists in history on each host; whether VS Code Copilot supports hooks; whether Codex has a covered file-read tool; whether Gemini's tool whitelist can hide built-ins; whether Claude Code's `PostToolUse` payload includes the tool response (the page excerpt I read did not show it); whether Gemini hooks carry a session id.
- **Tier 0 is weak by nature.** Without hooks, capture depends on the model calling tools. Say so plainly in docs.

## 13. Sources

- Claude Code hooks: https://code.claude.com/docs/en/hooks
- Claude Code permissions (bare tool-name deny removes the tool from context): https://code.claude.com/docs/en/permissions
- Codex hooks: https://learn.chatgpt.com/docs/hooks (the developers.openai.com address redirects here)
- Gemini CLI hooks reference: https://geminicli.com/docs/hooks/reference/
- GitHub Copilot hooks reference: https://docs.github.com/en/copilot/reference/hooks-reference (read from a stored copy dated 2026-10-27)
- Cross-agent memory tools: https://github.com/rohitg00/agentmemory, https://github.com/AVIDS2/memorix, https://github.com/akitaonrails/ai-memory
- Hooks as a shared integration point: https://towardsdatascience.com/unified-agentic-memory-across-harnesses-using-hooks/

Host capability details came from fetched doc summaries, not full reads of every page. Re-check before building.
