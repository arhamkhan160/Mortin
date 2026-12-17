# Benchmark results

- Generated: 2026-11-16T15:35:37.349Z
- Run: `2026-11-16T15-35-15-298Z`
- Driver: `fixture` (harness rehearsal — not a model result)
- Attempts per cell: 1
- Command: `node bench/runner.ts --driver=fixture`

The table is rendered from the metrics table (`mortin report`), not hand-written.

## Mortin bench report

> 18 of 18 runs are harness rehearsals (`driver=noop|fixture`), not model measurements. Their model-dependent columns are omitted.

| task | arm | tests_pass | files_touched | lines_added | lines_removed | tokens_input | tokens_output | reads_total | remember_calls | auto_drawers | reads_avoided | injections | injection_tokens | compactions | root_cause_correct | duration_ms |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| crlf-fingerprint | baseline | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1268 |
| crlf-fingerprint | nofp | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1202 |
| crlf-fingerprint | full | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1222 |
| nested-anchor | baseline | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1165 |
| nested-anchor | nofp | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1210 |
| nested-anchor | full | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1284 |
| patch-dedupe | baseline | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1054 |
| patch-dedupe | nofp | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1263 |
| patch-dedupe | full | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1194 |
| rank-recency | baseline | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1085 |
| rank-recency | nofp | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1269 |
| rank-recency | full | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1259 |
| structural-cap | baseline | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1099 |
| structural-cap | nofp | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1342 |
| structural-cap | full | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1091 |
| token-ceil | baseline | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1295 |
| token-ceil | nofp | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1288 |
| token-ceil | full | 1 | 1 | 1 | 1 | — | — | — | — | — | — | — | — | — | — | 1172 |

> Do not publish a number you did not measure. Rehearsal rows above exist to prove the harness;
> run `--driver=...` with a live model before quoting the headline claim.
