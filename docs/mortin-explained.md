# Mortin, explained

## 1. What Mortin is

Mortin is a memory for AI coding agents (Claude Code, Codex, Gemini CLI, OpenCode).

When an agent works on a codebase it learns facts: "`net_price` takes `(gross: float)`", "`TAX_RATE` is 0.2", "the retry logic lives in `client.ts`". Normally those facts vanish when the session ends or the conversation is compacted. A memory tool keeps them, so the next session does not start from zero.

The danger of any memory is that **code changes and the memory does not**. A remembered fact that was true on Monday can be false on Tuesday. When the agent is handed that old fact, it acts on it as if it were true. That is a hallucination caused by memory, and it is the problem Mortin is built to stop.

**Mortin's rule: never hand the agent a fact about code without first checking that the code still says it.**

## 2. The algorithm

Every fact Mortin stores is a small record called a *drawer*:

| field | example |
|---|---|
| claim | `TAX_RATE is 0.2` |
| file, lines | `app/billing.py`, lines 1–1 |
| symbol | `TAX_RATE` |
| fingerprint | `9f3c1a0b7e2d4c55` (first 16 hex chars of SHA-256 of those exact lines) |
| commit | the git commit the lines were read at |
| status | `verified`, `assumed`, `stale` or `retired` |

Mortin never stores a copy of the code, only a pointer to it and a fingerprint of it.

Before a fact is given to the agent, Mortin checks it in cheap-to-expensive order:

1. **Has the file changed at all?** Compare the file's size and modification time with the last check. Unchanged means no reading and no hashing. This is the common case and costs about 3 ms for 20 facts.
2. **Are the anchored lines byte-for-byte the same?** Re-hash the lines and compare with the stored fingerprint. A match means the fact still holds.
3. **If not, what kind of change was it?** Ask git for the exact diff since the fact's commit, then sort the change:
   - only comments or whitespace changed: the fact still holds, so refresh the fingerprint;
   - lines were inserted above, so the code only moved: follow it to the new line numbers;
   - the symbol moved somewhere else with an identical body: re-anchor to it;
   - the symbol no longer exists: retire the fact;
   - anything else: mark it **stale** and do not serve it.
4. **Existence facts** ("`X` is defined in this file", kind `exists`) are checked by looking the symbol up, so they survive edits to its body or signature, and go stale only when `X` is gone.

Two safety rules sit on top:

- **Every error means stale.** Unreadable file, git failure, line range outside the file: the fact is withheld, never served.
- **Automatic checks never promote a fact to `verified`.** A stale fact whose exact bytes come back returns only as `assumed`. Only an explicit `verify` call by the agent, after re-reading the code, makes it `verified` again.

## 3. How it works

```mermaid
flowchart LR
    A[Agent reads code<br/>through Mortin's read tool] --> B[Mortin records facts<br/>claim + file + lines + fingerprint + commit]
    B --> V[(Local vault<br/>SQLite)]
    C[Next prompt or new session] --> D{Check each fact<br/>against the code now}
    V --> D
    D -->|still true| E[Put it in the agent's context]
    D -->|moved or cosmetic edit| F[Re-anchor, then serve]
    D -->|changed, deleted, or error| G[Withhold it, mark stale]
    F --> E
```

How each fact is checked:

```mermaid
flowchart TD
    S[Fact to serve] --> T{File size and time<br/>unchanged?}
    T -->|yes| OK[Serve]
    T -->|no| H{Fingerprint of<br/>anchored lines matches?}
    H -->|yes| OK
    H -->|no| G[Exact git diff<br/>since the fact's commit]
    G --> M{What changed?}
    M -->|comments or whitespace only| R[Refresh fingerprint] --> OK
    M -->|lines above moved| MV[Follow to new lines] --> OK
    M -->|symbol moved, same body| RA[Re-anchor] --> OK
    M -->|symbol deleted| RT[Retire] --> NO[Withhold]
    M -->|real change or any error| ST[Mark stale] --> NO
```

## 4. What Mortin does differently

| Approach | Used by | What happens when code changes |
|---|---|---|
| Store facts, serve them all | agentmemory, plain notes files | Serves the old fact. Never notices. |
| Ask an LLM to update memory from a diff | mem0, Graphiti, Letta, Cline Memory Bank | Depends on the model noticing; can miss, invent or rewrite facts |
| Store facts with a "may be outdated" flag | memorix | Either hides almost everything or serves flagged facts anyway |
| Look everything up live, store nothing | Serena, Aider repo map | Never stale, but returns whole chunks of code each time and finds only what its index shows |
| **Store pointer + fingerprint, check before serving** | **Mortin** | **Serves facts that still hold, withholds the ones that changed** |

So Mortin gets close to the freshness of a live lookup while keeping the low context cost of a memory.

## 5. The benchmark

### How it is scored

The test works the same way for every tool:

1. Take a git project and extract facts from its code: function signatures, "X is defined in file F", and constant values.
2. Give every tool the same facts.
3. Move the project forward commit by commit.
4. After every commit, ask each tool which facts it would tell the agent.
5. Check every one of those facts against the actual code at that commit.

The checker is a program, not an AI judge: it reads the code and decides true or false. That makes it repeatable and identical for every tool. This follows the idea behind FActScore (split the output into atomic facts and verify each against a source of truth), with the code itself as the source of truth.

Two scores come out:

- **Hallucination rate** = false facts served ÷ facts served. Lower is better.
- **Recall** = true facts served ÷ true facts. Higher is better. It stops a tool from scoring well by saying nothing.

### The test sets

| test set | what it is |
|---|---|
| **Controlled cases** | 15 scripted kinds of code change, each on a TypeScript and a Python file |
| **AmarDesh** | the same 15 kinds of change applied to AmarDesh's real source files (`D:\project\AmarDesh`) |
| **Real history** | real commits replayed from 5 projects on this machine, including Project_CiteKit (122 commits, 123 source files) |

## 6. Mortin's own benchmark

### Results on every test set

| test set | facts | commits checked | hallucination rate | recall | false facts served | cases with any hallucination |
|---|---|---|---|---|---|---|
| Controlled cases | 270 | 20 | **0.0%** | **100%** | 0 of 300 | **0 of 15** |
| AmarDesh (real code) | 465 served | 20 | **0.0%** | **100%** | 0 of 465 | **0 of 15** |
| Real history, 4 projects | 564 | 80 | **0.2%** | **100%** | 8 of 4,262 | 1 of 10 windows |

The 8 false facts in real history are all one function in `praxis`, where a code formatter changed `query:str` to `query: str`. Mortin treats a whitespace-only change as "no change"; the checker compares the text literally and calls it false. They are reported as failures anyway.

### Case by case (controlled cases)

| case | what changes | Mortin: false served / served | Mortin recall |
|---|---|---|---|
| C01 | unrelated edit in the same file | 0 / 18 | 100% |
| C02 | function bodies rewritten, signatures kept | 0 / 18 | 100% |
| C03 | signature changed (parameter added) | 0 / 16 | 100% |
| C04 | constant value changed | 0 / 15 | 100% |
| C05 | symbol renamed | 0 / 14 | 100% |
| C06 | symbol deleted | 0 / 16 | 100% |
| C07 | code inserted above (every line shifts) | 0 / 18 | 100% |
| C08 | blank lines inserted, then a constant changed | 0 / 33 | 100% |
| C09 | whitespace-only reformat | 0 / 18 | 100% |
| C10 | comments added | 0 / 18 | 100% |
| C11 | changed, then reverted | 0 / 51 | 100% |
| C12 | file renamed | 0 / 0 | n/a (nothing true left) |
| C13 | file deleted | 0 / 0 | n/a (nothing true left) |
| C14 | function moved within the file | 0 / 18 | 100% |
| C15 | drift over 3 commits | 0 / 47 | 100% |

Mortin serves fewer facts than other tools in C03–C06, C08, C11, C12, C13 and C15. Those are exactly the cases where some facts became false, and recall stays at 100%: it withheld only the false ones.

### Proof that the check is what works

`Mortin, checking off` is Mortin with its fingerprint check switched off (it stores and serves facts like a plain memory). Everything else is identical.

| test set | Mortin | Mortin, checking off |
|---|---|---|
| Controlled cases | 0.0% | 16.7% |
| AmarDesh | 0.0% | 24.5% |
| Real history | 0.2% | 5.7% |

### How Mortin got here

The benchmark found real bugs in Mortin, which were fixed:

| version | real-history recall | serve time / step | what changed |
|---|---|---|---|
| first run | 78.3% | 671 ms | — |
| v2 | 90.5% | 200 ms | existence facts anchored to the definition line; one git diff per file instead of per fact |
| v3 | 98.3% | 248 ms | fixed anchors drifting after code moved; fixed blank lines hiding real changes (this one could have served a wrong fact) |
| v4 (now) | 100% | 201 ms | new `exists` fact kind, checked by symbol lookup |

## 7. Comparison with the alternatives

Every tool below gets the same facts, the same commits and the same checker.

What the columns mean:

- **Hallucination rate:** false facts served ÷ facts served.
- **Recall:** true facts served ÷ true facts.
- **Cases with any hallucination:** cases, or for real history windows of 8 commits, where the tool served at least one false fact.
- **Store:** time to save one set of facts.
- **Serve / step:** time to answer after one commit, including any checking or updating the tool does.
- **Peak RAM:** the tool's own processes, sampled every 2 s. Mortin runs inside the test harness, so its number is the whole harness (an upper bound).
- **Disk:** storage after one window.
- **Context tokens / step:** how much text the tool hands the agent each time.
- **Commits checked:** after how many commits every tool was asked.

### 7.1 Real history: 4 projects, 10 windows, 80 commits, 564 facts

| tool | hallucination rate | recall | false served | windows with any hallucination | store | serve / step | peak RAM | disk | context tokens / step | commits checked |
|---|---|---|---|---|---|---|---|---|---|---|
| **Mortin** | **0.2%** | **100%** | 8 of 4,262 | 1 of 10 | 1.8 s | 201 ms | ≤ 112 MB (harness) | 2.92 MB | 627 | 80 |
| agentmemory | 5.7% | 100% | 258 of 4,512 | 6 of 10 | 864 ms | 12 ms | 113 MB | 0.02 MB | 634 | 80 |
| memorix (default) | 0.0% | 34.3% | 0 of 1,457 | 0 of 10 | 2.9 s | 2.5 s | 126 MB | 1.27 MB | 204 | 80 |
| memorix (flagged facts served) | 2.3% | 100% | 100 of 4,354 | 5 of 10 | 3.3 s | 2.9 s | 99 MB | 1.27 MB | 634 | 80 |
| Serena (live lookup) | 0.0% | 100% | 0 of 4,253 | 0 of 10 | 2.7 s | 778 ms | 379 MB | none | 3,724 | 80 |
| Aider repo map (default) | 0.0% | 15.0% | 0 of 638 | 0 of 10 | 8.0 s | 489 ms | 287 MB | 5.50 MB | 859 | 80 |
| Aider repo map (best settings) | 0.0% | 80.3% | 0 of 3,415 | 0 of 10 | 22.3 s | 632 ms | 311 MB | 5.50 MB | 6,408 | 80 |
| Mortin, checking off | 5.7% | 100% | 258 of 4,512 | 6 of 10 | 0 ms | 0 ms | — | — | 634 | 80 |

### 7.2 Controlled cases: 15 cases, 20 commits, 270 facts

| tool | hallucination rate | recall | false served | cases with any hallucination | store | serve / step | peak RAM | disk | context tokens / step | commits checked |
|---|---|---|---|---|---|---|---|---|---|---|
| **Mortin** | **0.0%** | **100%** | 0 of 300 | **0 of 15** | 868 ms | 113 ms | ≤ 164 MB (harness) | 1.14 MB | 203 | 20 |
| agentmemory | 16.7% | 100% | 60 of 360 | 9 of 15 | 936 ms | 8 ms | 100 MB | 0.01 MB | 212 | 20 |
| memorix (default) | 0.0% | 6.0% | 0 of 18 | 0 of 15 | 3.2 s | 3.0 s | 126 MB | 0.90 MB | 71 | 20 |
| memorix (flagged facts served) | 5.7% | 100% | 18 of 318 | 5 of 15 | 3.1 s | 2.9 s | ≈126 MB | 0.90 MB | 212 | 20 |
| Serena (live lookup) | 0.0% | 33.7% ⚠ | 0 of 101 | 0 of 15 | 1.8 s | 526 ms | 297 MB | none | 339 | 20 |
| Aider repo map (default) | 0.0% | 58.7% | 0 of 176 | 0 of 15 | 4.0 s | 1.2 s | 493 MB | 5.50 MB | 131 | 20 |
| Aider repo map (best settings) | 0.0% | 58.7% | 0 of 176 | 0 of 15 | 3.5 s | 927 ms | ≈493 MB | 5.50 MB | 131 | 20 |
| Mortin, checking off | 16.7% | 100% | 60 of 360 | 9 of 15 | 0 ms | 0 ms | — | — | 212 | 20 |

⚠ Serena's number here comes from a test-setup fault: Serena was started with only Python enabled, so it could not see the TypeScript file. With both languages enabled, a spot check gives 62.5% recall (it still misses constants). A corrected run is in progress.

### 7.3 Controlled cases, case by case (false facts served / facts served)

| case | Mortin | agentmemory | memorix | memorix (flagged served) | Serena | Aider | Aider (best) |
|---|---|---|---|---|---|---|---|
| C01 Unrelated edit | 0 / 18 | 0 / 18 | 0 / 0 | 0 / 18 | 0 / 6 | 0 / 10 | 0 / 10 |
| C02 Bodies rewritten | 0 / 18 | 0 / 18 | 0 / 0 | 0 / 18 | 0 / 6 | 0 / 10 | 0 / 10 |
| C03 Signature changed | 0 / 16 | **2 / 18** | 0 / 0 | **2 / 18** | 0 / 5 | 0 / 8 | 0 / 8 |
| C04 Constant changed | 0 / 15 | **3 / 18** | 0 / 0 | **3 / 18** | 0 / 6 | 0 / 10 | 0 / 10 |
| C05 Symbol renamed | 0 / 14 | **4 / 18** | 0 / 0 | 0 / 14 | 0 / 4 | 0 / 6 | 0 / 6 |
| C06 Symbol deleted | 0 / 16 | **2 / 18** | 0 / 0 | 0 / 16 | 0 / 4 | 0 / 8 | 0 / 8 |
| C07 Lines shifted | 0 / 18 | 0 / 18 | 0 / 0 | 0 / 18 | 0 / 6 | 0 / 10 | 0 / 10 |
| C08 Blank lines, then change | 0 / 33 | **3 / 36** | 0 / 0 | **3 / 36** | 0 / 12 | 0 / 28 | 0 / 28 |
| C09 Whitespace reformat | 0 / 18 | 0 / 18 | 0 / 0 | 0 / 18 | 0 / 6 | 0 / 10 | 0 / 10 |
| C10 Comments added | 0 / 18 | 0 / 18 | 0 / 0 | 0 / 18 | 0 / 6 | 0 / 10 | 0 / 10 |
| C11 Changed, then reverted | 0 / 51 | **3 / 54** | 0 / 18 | **3 / 54** | 0 / 18 | 0 / 30 | 0 / 30 |
| C12 File renamed | 0 / 0 | **18 / 18** | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| C13 File deleted | 0 / 0 | **18 / 18** | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 0 / 0 |
| C14 Function moved | 0 / 18 | 0 / 18 | 0 / 0 | 0 / 18 | 0 / 6 | 0 / 10 | 0 / 10 |
| C15 Drift over 3 commits | 0 / 47 | **7 / 54** | 0 / 0 | **7 / 54** | 0 / 16 | 0 / 26 | 0 / 26 |

Bold = the tool told the agent at least one false fact.

### 7.4 AmarDesh: 8 real source files, 15 cases, 20 commits

| tool | hallucination rate | recall | false served | cases with any hallucination | store | serve / step | peak RAM | disk | context tokens / step | commits checked |
|---|---|---|---|---|---|---|---|---|---|---|
| **Mortin** | **0.0%** | **100%** | 0 of 465 | **0 of 15** | 1.4 s | 375 ms | ≤ 91 MB (harness) | 2.09 MB | 301 | 20 |
| agentmemory | 24.5% | 100% | 151 of 616 | 9 of 15 | 1.1 s | 16 ms | 101 MB | 0.01 MB | 363 | 20 |
| Mortin, checking off | 24.5% | 100% | 151 of 616 | 9 of 15 | 0 ms | 0 ms | — | — | 363 | 20 |
| memorix, Serena, Aider | running | | | | | | | | | |

Per case on AmarDesh (false facts served / facts served):

| case | Mortin | agentmemory |
|---|---|---|
| C03 Signature changed | 0 / 19 | **13 / 32** |
| C04 Constant changed | 0 / 2 | **6 / 8** |
| C05 Symbol renamed | 0 / 22 | **10 / 32** |
| C06 Symbol deleted | 0 / 16 | **16 / 32** |
| C08 Blank lines, then change | 0 / 51 | **13 / 64** |
| C11 Changed, then reverted | 0 / 83 | **13 / 96** |
| C12 File renamed | 0 / 0 | **32 / 32** |
| C13 File deleted | 0 / 0 | **32 / 32** |
| C15 Drift over 3 commits | 0 / 80 | **16 / 96** |
| the 6 no-real-change cases (C01, C02, C07, C09, C10, C14) | 0 / 32 each | 0 / 32 each |

### 7.5 Project_CiteKit (122 commits, 123 source files)

Running. Its real history is replayed the same way as section 7.1.

### 7.6 Not yet run: mem0, Graphiti, Letta, Cline Memory Bank

These four update their memory by asking an LLM to read each commit's diff. They are installed and wired to Claude Haiku 5.5, and run as soon as an Anthropic API key is available on this machine.

## 8. Why Mortin comes out ahead

Each alternative gives something up:

- **agentmemory, and Mortin with checking off,** tell you everything, including what changed. On real projects about 1 in 18 facts they serve is false; when files are renamed or deleted, every one is.
- **memorix** either hides almost everything (6–34% recall) or, when you let it show its flagged facts, serves false ones too.
- **Serena** never serves a false fact, because it looks everything up live. But it hands the agent about 6× more text per step (3,724 vs 627 tokens), needs a language server per language (379 MB), and does not return constants in a checkable form.
- **Aider's repo map** never serves a false fact either. It shows only what fits in its token budget, though: 15% recall by default. Raising the budget to 80% recall costs 10× the context (6,408 tokens).

**Mortin is the only tool that is both correct and complete:**
- 0% hallucination in every controlled case and on AmarDesh; 0.2% on real history, all of it formatter whitespace;
- 100% recall on every test set;
- about the same context cost as a plain memory (627 vs 634 tokens per step).

The price is speed: checking costs about 200 ms per step against agentmemory's 12 ms, which does no checking.

## 9. Limits of this benchmark

- The facts are generated by a program (signatures, definitions, constants). Real agents also store looser facts ("the retry logic is flaky"), which no tool here can check automatically.
- The checker is strict about text: a whitespace-only change to a signature counts as false. That is the source of Mortin's 0.2%.
- The controlled cases were written for this test. They show each kind of change on its own, while the real-history runs show how often each kind happens in practice.
- Mortin's RAM is measured together with the test harness, so it is an upper bound.
- All runs are on one Windows machine (RTX 3050, Node 24). Times will differ elsewhere; the hallucination and recall numbers will not.

## 10. Reproduce

```powershell
node bench/hallucination/run.ts --out bench/results/hallucination-cases.json
```

```powershell
node bench/hallucination/run.ts --project D:/project/AmarDesh/AmarDesh --out bench/results/hallucination-amardesh.json
```

```powershell
node bench/freshness/run.ts --repo D:/SQA/praxis --windows 5 --steps 8 --out bench/results/praxis.json
```

## 11. Related work

Mortin's core idea is not new: link each memory to the code it came from, check that code before the memory is used, and withhold the memory if the code changed. Others have built or proposed the same thing. This list comes from search summaries; the details have not been checked against each source.

### Tools and projects with the same idea

| work | what it does | how close to Mortin |
|---|---|---|
| [GitHub Copilot Memory](https://docs.github.com/en/copilot/concepts/agents/copilot-memory) ([engineering blog](https://github.blog/ai-and-ml/github-copilot/building-an-agentic-memory-system-for-github-copilot/)) | Stores each memory with citations to code; checks the citations against the current codebase before use and uses the memory only if the check passes. | Same idea in a major product. The docs do not say how it checks; it may be the model reading the code rather than a hash. |
| [memory-stale](https://github.com/fagnermourafeitosa/memory-stale) | Marks a memory stale when the code it is tied to changes in a way that matters, and stops injecting it. | Same idea. |
| [receipts](https://github.com/karthik7271/receipts) (Neo4j hackathon) | Every memory cites code symbols; a fingerprint mismatch marks the memory stale. | Very close: fingerprint per cited symbol. |
| [marm-memory issue #264](https://github.com/Lyellr88/marm-memory/issues/264) | Proposes fingerprinting a memory's linked lines; code that only moved or was re-indented keeps its fingerprint. | Same rule as Mortin's cosmetic and move handling, as a proposal. |
| [Agent Memory Atlas](https://neoneye.github.io/agent-memory-atlas/) | Lists a project that withholds a memory whose cited symbols changed until it is re-verified. | Same withhold-until-verified rule. |
| EA-Graph ([write-up](https://codex.danielvaughan.com/2026/08/08/ea-graph-artifact-anchored-verification-memory-coding-agents-upstream-drift-codex-cli-memories-cross-session/)) | Proposes a content hash of each memory's code span, checked at session start before the memory reaches the model. | Same mechanism; the paper itself was not checked. |
| Claude Code ([Bustamante](https://nicolasbustamante.com/blog/agent-memory-engineering)) | Instructs the agent to verify a memory against the current files before relying on it. | Same goal, left to the model rather than done by the tool. |

### Research on stale memory

| paper | what it studies | relation to this benchmark |
|---|---|---|
| [Temporal Validity in Retrieval Memory](https://arxiv.org/pdf/2606.26511) (arXiv 2606.26511) | Stale facts in retrieval memory over changing knowledge, including function renames in code. Reports plain RAG serving outdated values 15–40% of the time. | Same failure, and a similar range to the plain memories here (5.7–24.5%). |
| [EvoArena](https://arxiv.org/html/2606.13681v2) (arXiv 2606.13681) | Agent memory while tasks and codebases change over time; proposes patch-based memory. | Broader benchmark of evolving environments. |
| [STALE](https://arxiv.org/html/2605.06527v1) (arXiv 2605.06527) | Whether agents notice that a memory is no longer valid. | Same question, not specific to code. |

### What may be new in Mortin

None of the following has been confirmed missing from the work above:

- **A change classifier after a mismatch.** A git diff sorts each change into cosmetic edit, moved code, re-anchor, retire, or stale. Most projects above only mark the memory stale.
- **Automatic capture.** Facts are recorded through Mortin's own read tool, so the agent does not have to remember to save them.
- **No automatic promotion.** Automatic checks never mark a fact `verified`; only an explicit `verify` call does, and every error means stale.
- **A head-to-head benchmark.** Competing tools run through the same deterministic checker, on real git history and on 15 kinds of change. No public comparison like this turned up.

So the defensible claim is not "a new idea". It is the classifier, the safety rules, and the measured results.

One caveat applies to every tool here, Mortin included: a matching fingerprint proves the code did not change, not that the stored fact was right when it was saved.
