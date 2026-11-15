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
