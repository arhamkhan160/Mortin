# Mortin

> Git remembers the code. The vault remembers what the agent concluded and where it came from. The diff decides whether the change matters.

Mortin is an OpenCode plugin that gives a coding agent a permanent, verifiable memory, so its knowledge survives context compaction, session clears and model switches.

- The **chest** is a SQLite vault on disk (`.mortin/vault.db`).
- A **drawer** is one falsifiable claim plus a pointer into the code (file, symbol, line range) and a fingerprint of the anchored bytes. No source code is stored.
- Capture is structural: the plugin owns the read and search tools, so the chest fills itself even when the model records nothing.
- Staleness is detected lazily, at injection time, by stat-then-hash on candidate drawers only. No watcher, no git hook, no daemon.
- Compaction summaries are rendered deterministically from drawer rows, never written by a model.

## Status

M0–M4 are implemented: vault and storage adapter, owned read/search capture and
injection, deterministic compaction, lazy staleness verification, and the
benchmark harness plus `mortin report`. The benchmark harness is complete, but
the bundled drivers (`noop`, `fixture`) are rehearsals: model-dependent numbers
are not published until a live driver runs. M5 (inspector) and M6 (desktop host)
are deliberately not built.

See `docs/verification.md` for acceptance evidence, `docs/design.md` for
tradeoffs and named failures, and `docs/bench.md` for the harness output. The
full design is `MORTIN-SPEC.md`.

## Install in your project

Requires Node >= 22.5 and git. In the repository your agent works on:

```sh
npx mortin setup
```

Setup finds the agents you use (Claude Code, Codex, Gemini CLI, Copilot CLI), shows the hooks, MCP server and instruction snippet it will add, and writes them when you confirm. Pass `--agent claude` to pick one, `--yes` to skip the question. Start a new agent session afterwards. The vault lives in `.mortin/` in your repository; nothing leaves your machine.

For faster hooks, install it once globally (`npm i -g mortin`) and run `mortin setup`.

## Develop


Requires Node >= 22.5 (uses built-in `node:sqlite`; `bun:sqlite` is used automatically under Bun).

```sh
npm install
npm test
node src/cli/index.ts remember --claim "listOrders filters status == PAID" --file src/orders.ts --symbol listOrders
node src/cli/index.ts recall --file src/orders.ts
node bench/runner.ts --driver=fixture --attempts=1   # harness rehearsal
node src/cli/index.ts report                         # markdown from the metrics table
```

The vault is created at `.mortin/vault.db` inside the repository root. Every key in `mortin.json` is optional.

## Design rules

- Never store source code in the vault: claims, pointers and fingerprints only.
- Never reimplement the agent loop, tool calling or compaction; use OpenCode hooks.
- Zero native modules, zero background processes in v1.
- Every failure path resolves to `stale`, never to `verified`.
