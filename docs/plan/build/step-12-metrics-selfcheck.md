---
type: plan
title: "Step 12: metrics and self-check"
---

# Step 12: metrics and self-check

- **Builds:** `src/metrics/`, `skills/process/selfcheck/` (since renamed `unslop`, with `loopfactory unslop`), the `Caused-by` rule, the deletion
  rule.
- **Done when:** `metrics` prints four weeks of a real repo; the self-check gives at most three
  cited proposals and the full removal list.
- **Test:** `bun test` on recorded, scrubbed `gh` output.
- **Eval cases:** `selfcheck` on a fixture with recorded metrics, history and usage: every
  proposal cites `path:line` or a PR, there are at most three, the unused fixture skill is in the
  removal list and the `insurance` one is not.
- **Reads:** [section 10](../self-improvement.md).

Up: [build plan](index.md).
