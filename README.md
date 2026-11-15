# Mortin

> Git remembers the code. The vault remembers what the agent concluded and where it came from. The diff decides whether the change matters.

Mortin is an OpenCode plugin that gives a coding agent a permanent, verifiable memory, so its knowledge survives context compaction, session clears and model switches.

- The **chest** is a SQLite vault on disk (`.mortin/vault.db`).
- A **drawer** is one falsifiable claim plus a pointer into the code (file, symbol, line range) and a fingerprint of the anchored bytes. No source code is stored.
- Capture is structural: the plugin owns the read and search tools, so the chest fills itself even when the model records nothing.
- Staleness is detected lazily, at injection time, by stat-then-hash on candidate drawers only. No watcher, no git hook, no daemon.
- Compaction summaries are rendered deterministically from drawer rows, never written by a model.

## Status

M0 (vault, storage adapter, tools, CLI) is implemented. M1–M4 follow the build specification in `MORTIN-SPEC.md`; no UI exists before M4.

## Quick start

Requires Node >= 22.5 (uses built-in `node:sqlite`; `bun:sqlite` is used automatically under Bun).

```sh
npm install
npm test
node src/cli/index.ts remember --claim "listOrders filters status == PAID" --file src/orders.ts --symbol listOrders
node src/cli/index.ts recall --file src/orders.ts
```

The vault is created at `.mortin/vault.db` inside the repository root. Every key in `mortin.json` is optional.

## Design rules

- Never store source code in the vault: claims, pointers and fingerprints only.
- Never reimplement the agent loop, tool calling or compaction; use OpenCode hooks.
- Zero native modules, zero background processes in v1.
- Every failure path resolves to `stale`, never to `verified`.

See `docs/verification.md` for the verification results and `MORTIN-SPEC.md` for the full design.
