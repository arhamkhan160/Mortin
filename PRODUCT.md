# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Site: static multi-page build with Vite in `web/`, Three.js required by the user. Product: Node CLI and npm package (`mortin`) built from `src/` with `tsc`.

## Users

Primary visitor of the site: reviewers and judges assessing Mortin as a project. They need to understand what it does, see it proven, and see that it is real and usable. (Confirmed.)

Users of the product itself: developers who run AI coding agents (Claude Code, Codex, Gemini CLI, Copilot CLI, any MCP client) on their own repositories.

## Product Purpose

Mortin is a memory for AI coding agents. It keeps what an agent learned about a codebase across sessions, context compaction and model switches, and checks every memory against the current code before handing it to the agent, so a fact that changed is withheld instead of served.

## Positioning

Other agent memories store notes and serve them back. Mortin re-checks each memory against the code as it is now, follows code that only moved, and withholds memories whose code changed. In the project's hallucination benchmark it served 0 false claims of 300 while serving 100% of the true ones.

Inferred, not confirmed: the site leads with this mechanism and proof; installation is the immediate action.

## Operating Context

Installed per repository with `npx mortin setup`, which finds the agents in use, shows the config diff (hooks, MCP server, instruction snippet) and writes it on confirmation. Runs locally; no account, no key, code never leaves the machine. Memory lives in `.mortin/` in the repository.

## Capabilities and Constraints

- Agent tools: recall, remember, verify, why, dead end, read, search, intend edit.
- Requires Node 22.5+ and git.
- Do not reveal internal structure on the public site (storage engine, fingerprinting method, diff classification).
- Not yet published to npm. No licence chosen. No pricing.

## Brand Commitments

- Name: Mortin (lowercase wordmark used so far, not binding).
- User-pinned for the site: black and yellow as the main colours, a mix of dark and bright sections, Three.js 3D with scroll-driven animation (voyc.ai cited for scroll and 3D behaviour), real images where useful, no AI-generated look.

## Evidence on Hand

- `bench/results/hallucination-cases.md`: 15 code-change cases, 6 compared tools (Mortin, agentmemory, memorix, memorix with suspects served, Serena, Aider repo map), false claims served, recall, cost per arm.
- `docs/eval-results.md` and `bench/results/freshness-best.md`: 3 real repositories, 564 claims, 4,512 checks; Mortin 0.0% stale-serve vs 5.7% for notes, recall 78.3%.
- Absent and not to be fabricated: users, customers, testimonials, logos, adoption numbers, pricing, a hosted service.

## Product Principles

1. Prove, never claim: every number on the site comes from the benchmark files.
2. A memory that cannot be checked is not served; the site should make that rule visible.
3. Explain the effect, not the internals.
4. Installation is one command and shows its changes before writing.
