# Verification log

Running record of the checks required by `MORTIN-SPEC.md` §23 and by each
milestone's acceptance criteria. Newest milestone first.

## Environment

| Item | Value |
|---|---|
| Date | 2026-11-15 |
| OS | Windows (win32) |
| Node | v24.18.1 (built-in `node:sqlite`) |
| Bun | 1.4.4 (run through `npx bun`; not installed globally) |
| OpenCode | v2.3.0 (global CLI) |
| Git | 2.55.0.windows.3 |
| Install | `npm install` → 6 packages, no compiler, no postinstall build |

The spec assumes Bun as the primary runtime. This machine has no global `bun`
binary, so scripts are Node-first and `npx bun` is used to exercise the Bun
path. Both test runs are recorded below. The dependency graph is identical in
both cases; nothing is native.
---

## §23 — Pre-build verification tests

### 23.1 Does the `context` hook expose the session id?

**Result: yes (type-level).** `@opencode/plugin@2.3.0` (the installed CLI
version) declares:

```ts
interface SessionRequest { readonly sessionID: Session.ID; system: Array<SystemPart>; ... }
interface SessionContext extends SessionRequest { readonly agent: Agent.ID; tools: Record<...> }
```

`SessionContext` is the payload of `ctx.session.hook("context", ...)`, so
`sessionID` is available without the `prompt`-hook cache.

**Runtime confirmation:** scheduled for M1, where the hook is first wired.
**Fallback if the runtime payload differs:** derive the session from the
`prompt` hook and cache it in memory (spec §23.1). No schema change needed.

### 23.2 Can a `context` hook remove the native `read` / `grep` tools?

**Result: yes (type-level).** `SessionContext.tools` is a mutable
`Record<string, {description, input}>`, not `readonly`, and the hook receives
the object that is sent to the model. `delete event.tools.read` is valid.

**Runtime confirmation:** scheduled for M1 (a real session must be observed to
prove the model cannot reach the native tools).
**Fallback if the runtime object is a copy:** `capture.ownReadTools=false`
(Option A), record the loss of guaranteed capture, and keep the native tools.
Exposing both tool sets is explicitly not allowed.

### 23.3 Does `instructions.entry` survive compaction?

**Result: not relied upon.** The API exists
(`ctx.session.instructions.entry.*`), but whether it survives three compactions
has not been tested. Mortin stores everything in SQLite from day one and uses no
instruction entries, so the answer cannot invalidate the design.

**Fallback:** already the chosen path — SQLite is the only store.

### 23.4 Do free models work inside the SDK host?

**Result: not tested.** There is no SDK host until M6, and no authenticated
model session was used in M0. The CLI and bench path will call OpenCode through
its own host. No free-tier API call is made directly by Mortin.

**Fallback:** document that the desktop host requires a paid/local provider and
add an Ollama path at M6 (spec §23.4).

### 23.5 What is the practical size limit of `ctx.storage`?

**Result: irrelevant by design.** `ctx.storage` is not used. The vault is
`.mortin/vault.db` behind the storage adapter (§7.1). Only the vault path is
configuration.

### 23.6 How many compaction messages does the `compaction` hook receive?

**Result: the payload is `SessionContext` + a writable `result`, not a
guaranteed full transcript.** The summary renderer (§11) is therefore
deterministic from database rows and never reads the transcript. This matches
the spec's safer branch.

**Fallback:** already the chosen path.

### 23.7 Which SQLite backend exists in each host?

| Host | Backend | Evidence |
|---|---|---|
| Node CLI / bench (this machine) | `node:sqlite` | `npm test`; write in one process, read in a new process |
| Bun CLI / TUI runtime | `bun:sqlite` | `npx bun src/cli/index.ts ...` wrote a drawer, a second Bun process read it back |
| Fallback for any host without either | `sql.js` (WASM) | forced-backend test; persists through an atomic rename and survives reopen |

Selection order is `bun:sqlite` → `node:sqlite` → `sql.js`, and every CLI run
logs the selected backend on stderr, e.g. `[mortin] storage backend:
bun:sqlite (.mortin/vault.db)`. The metric `storage_backend` is recorded on
open.

**Runtime probe still open:** an actual TUI session and an actual SDK host were
not launched. Both hosts receive the same adapter; the fallback (`sql.js`) is
tested. This is recorded as the one §23 item that needs a live host, and it is
re-tested at M1 when the plugin is first loaded.

---

## M1 — Capture and injection

Status: **complete** (plugin runtime exercised through `FakeHost`; a live TUI
session is still open, see below).

| Acceptance criterion | Evidence |
|---|---|
| One `access` row per `read_code` call, at least one auto drawer per file read, zero `remember` calls | `test/integration/m1.test.ts` → "M1 zero-remember session fills the chest from owned read tools": 20 calls → 20 `access` rows, 6 structural auto facts for 6 files, 0 model drawers |
| 20-turn zero-remember session renders a non-empty read block and ≥5 structural facts | Same test; measured values below |
| Every model call logs an injection with `tokens <= budgetTokens` and `auto_facts <= autoFactBudget` | 20/20 calls within 1200 tokens (max 173) and 200 auto facts (max 6) |
| A 500-drawer vault stays inside budget and logs `injection_dropped_count` | `test/integration/m1.test.ts` → "M1 inflated vault stays inside budget and logs drops"; measured 1190 tokens, 446 dropped |
| Injection never exceeds one `<chest>` block per call | Asserted on every one of the 20 turns and in `test/unit/inject.test.ts` |
| Removing the plugin restores native `read` and `grep` | Same test after `installed.cleanup()`: `read`, `grep`, `edit` are back; `read_code` is gone |

Additional M1 coverage:

- `test/unit/inject.test.ts`: rank weights, recency, id tie-break, input-order
  independence, read-block 8-file/150-token caps, section order, single chest,
  budget trim and metric rows.
- `test/unit/edits.test.ts`: hunk ranges, pure deletions, per-file diff parsing,
  CRLF/backslash path normalization.
- `test/unit/read-tools.test.ts`: default window, offset/limit clamping, empty,
  binary, traversal and out-of-range rejection, git and non-git search,
  deterministic truncation, one access row per read/file.
- Edit anchors are one auto drawer per `(task, file)` and update in place;
  each detected edit writes an `access` row with `action='edit'`
  (`test/integration/m1.test.ts`, second test).

### Measured numbers (20-turn zero-remember session)

```text
read_code calls ............ 20
access rows (action=read) ... 20
structural auto facts ....... 6   (alpha, Beta, Gamma, delta, Epsilon, zeta)
model drawers ............... 0   (remember was never called)
injection_tokens ........... 16, 68, 89, 110, 130, 153, then 173 x 14
injection_auto_facts ....... 0, 1, 2, 3, 4, 5, then 6 x 14
injection_dropped_count .... 0 x 20
chest blocks per call ....... 1
```

Final chest read block (excerpt):

```text
read this task (do not re-read unless the fingerprint changed):
- src/beta.ts:1-3
- src/alpha.ts:1-3
- src/zeta.ts:1-3
- src/epsilon.ts:1
- src/delta.ts:1
- src/gamma.ts:1-3
- unrecorded: 20 reads, 0 edits since last checkpoint
```

Inflated-vault run (500 model drawers anchored to one already-read file):

```text
injection_tokens ........... 1190  (budget 1200)
injection_dropped_count .... 446
injection_auto_facts ....... 0     (auto facts are dropped first)
verify_truncated ........... 461   (verifyCandidatesMax = 40)
chest blocks ............... 1
```

Building the chest twice from unchanged vault/repo state returns identical
bytes (`first.text === second.text`).

### Commands and observed results

```text
> npm test
ℹ tests 63
ℹ pass 63
ℹ fail 0

> npx bun test
61 pass
0 fail
Ran 61 tests across 11 files.

> npx tsc --noEmit
(no output)

> npm run check:native
native dependency check: ok (no native modules, no install scripts)
```

The Bun count is two lower because Bun's `node:test` shim does not count the
file-level entries for the support files `test/helpers.ts` and
`test/plugin-host.ts`; every test definition passes in both runtimes.

### Runtime boundary still open

A live OpenCode TUI session with an authenticated model was not run. The hook
and tool-mutation contract is checked against the installed
`@opencode/plugin@2.3.0` types and exercised end-to-end through `FakeHost`,
which implements the same seam (tool transform, context hook, prompt hook,
VCS diff). The §23.1/23.2 runtime confirmation therefore remains the one item
that needs a live host; the fallback path (`capture.ownReadTools=false`) is
still available and documented.

---

## M0 — Vault, storage adapter, tools, no hooks

Status: **complete**.

| Acceptance criterion | Evidence |
|---|---|
| `mortin remember` in one process, `mortin recall --file` in a new process returns the drawer | `test/integration/m0.test.ts` → "a drawer written in one process is readable from a new process" (spawns the real CLI twice) |
| `bun install` then `bun test` with no compiler and no postinstall build | `npm install` (6 packages) + `npm test` 41/41 and `npx bun test` 40/40; `npm run check:native` passes; `package.json` has no install/postinstall scripts |
| Adapter selects a backend and logs it, in both runtimes | `test/unit/db.test.ts`; stderr log observed under Node (`node:sqlite`) and Bun (`bun:sqlite`); sql.js forced-path test |
| A drawer written at commit A, file edited, then `recall` reports `stale`; unrelated drawers untouched | `test/integration/m0.test.ts` → "an edit marks the anchored drawer stale and leaves unrelated drawers untouched" |
| Moving a function without changing its body re-anchors and keeps `verified` | `test/integration/m0.test.ts` → "moving a function without changing its body re-anchors and keeps verified" (verified moves from lines 3–5 to 7–9) |
| `structural.ts` maps a read result to at most 2 auto drawers, deduplicated by `(file, symbol)` | `test/unit/structural.test.ts` (5 tests: cap, offset, in-result dedupe, existing dedupe, `maxFacts=0`) |
| Unit tests cover fingerprint, regex anchors, hedged-claim rejection, structural extraction | `test/unit/fingerprint.test.ts`, `anchor.test.ts`, `drawers.test.ts`, `structural.test.ts` |
| No hook, no injection, no UI exists yet | `src/` contains only `core/`, `capture/structural.ts`, `tools/`, `plugin/config.ts`, `plugin/log.ts`, `meter/record.ts`, `cli/`; there is no `inject/`, `compaction/`, `guard/`, `apps/` |

### Commands and observed results

```text
> npm install
added 6 packages, and audited 7 packages in 5s
found 0 vulnerabilities

> npm test
ℹ tests 41
ℹ pass 41
ℹ fail 0

> npx bun test
40 pass
0 fail
Ran 40 tests across 7 files.

> npm run check:native
native dependency check: ok (no native modules, no install scripts)

> npx tsc --noEmit
(no output)
```

### M0 scope note

`dead_end` is included because it is a thin wrapper over `remember` and its
absence would leave the highest-value guardrail untested through M1. Nothing
else from M1+ was built.

---

## Deviations from the spec (and why)

Per §0: observed behaviour wins, the intent is kept, the difference is written
down.

1. **Re-anchoring compares whole-range fingerprints, not a separate body hash.**
   The schema (§7) stores only `fingerprint = sha256(anchor bytes)`. Searching
   candidate symbol ranges for an equal fingerprint is stricter and needs no
   extra column. Consequence: a move that also changes indentation resolves to
   `stale` instead of re-anchoring. That is the safe direction (D23), and it
   does not weaken the acceptance case (a body-preserving move).
2. **`dead_end` without `files` uses the sentinel anchor `"(task)"`.** The
   schema makes `file` NOT NULL, while §12.5 makes `files` optional. The
   sentinel is never read from disk and `checkDrawer` skips it; task drawers
   retire with their task. Recorded rather than rejecting a documented optional
   input.
3. **Scripts are Node-first.** `bun` is not installed on the build machine.
   `npm test` runs `node --test`; `npm run test:bun` runs `bun test`. Both pass.
   The plugin itself imports only Web-standard / Node built-ins and takes host
   services from `ctx`, so the Bun-only import (`bun:sqlite`) is isolated inside
   the storage adapter.
4. **`test:bun` reports fewer tests than `node --test`** (currently 61 vs 63;
   it was 40 vs 41 at M0). Bun's `node:test` shim does not count the file-level
   entries for support files such as `test/helpers.ts` and
   `test/plugin-host.ts`. No test is failing; the difference is in the shim's
   reporting, not in coverage.
5. **Two small modules not named in §15** were added:
   `src/core/paths.ts` (the single Windows path/case/long-path boundary required
   by §28.1) and `src/tools/context.ts` (the dependency bundle shared by tools
   and CLI). No behaviour was invented; they are boundaries the spec describes
   but does not file.
6. **A `counter` table is added to the schema for drawer ids.** A `TEXT` primary
   key cannot use `AUTOINCREMENT`, and deriving the next id from `MAX(id)` would
   reuse ids after a task's drawers are deleted. The counter is seeded from
   existing rows on first open, so `d-0001`, `d-0002`, … remain stable and gaps
   are never reused. No other table was added or changed.
7. **`recall` triggers lazy verification in M0.** §9.3 belongs to M3 for the
   injection path, but M0's acceptance test requires `recall` to report `stale`,
   so the same `checkDrawer` is used. The stat cache, git hunk classification
   and injection caps are still M3/M1 work and are not implemented.
8. **The native-dependency guard treats the dev-only graph differently.** The
   installed `@opencode/plugin` dev dependency pulls `@opencode/util`, which
   pulls npm's own tooling, including `node-gyp` (a JS build tool with no
   `binding.gyp` and no install script). The guard now enforces banned package
   *names* on the production graph and still rejects any install script or
   `binding.gyp` anywhere. The shipped plugin still has zero native modules and
   `npm install` runs no compiler. This keeps the guard's intent (§28.2) without
   failing on a dev-only transitive package.

---

## Open items carried into M2

- Runtime confirmation of §23.1/23.2 by loading the plugin in a real TUI
  session, and verifying that the native `read`/`grep` tools disappear. The
  contract is exercised through `FakeHost` and matches the v2.3.0 types.
- The vault stores no source code; this is asserted by reviewing the schema
  (no `content`/`text` column), not yet by a test. A CI assertion will be added
  with the compaction/injection tests.
- M2: compaction hook, deterministic summary, and sweep are not built yet.
