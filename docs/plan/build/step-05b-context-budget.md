---
type: plan
title: "Step 5b: baseline context budget"
---

# Step 5b: baseline context budget

- **Builds:** `src/context.ts` (`loopfactory context`, `--record`), `src/check/context-budget.ts`,
  `evals/context.jsonl`, the `contextBudget` field, a fixture app with an `AGENTS.md` at the size
  limit of [section 3](../layout.md) (replaced by the output of `new-app` in
  [step 7](step-07-setup-placement.md)).
- **Done when:** `context` prints one line per skill description, agent listing, command and
  `AGENTS.md` with a total, for the plugin and the fixture app; the first total is recorded and
  the budget is set just above it; a fixture skill whose description pushes the total over the
  budget turns `check` red, and the same skill with a raised budget is green.
- **Test:** `bun test` with a fixture plugin and fixture app, one under and one over the budget.
  One live comparison: the input tokens of an empty headless session with and without the plugin
  (read by the transcript reader of [step 4](step-04-usage.md)) against the static total; the
  ratio is recorded in [section 20](../unverified.md).
- **Eval cases:** none, code only. From here on a PR that adds a skill or an agent shows its cost
  in the `context` total.
- **Why its own step:** the number has to exist before the later skills arrive, so each of them
  pays against the budget; it is too small to wait for [step 12](step-12-metrics-selfcheck.md).
- **Reads:** [section 10](../self-improvement.md), [section 3](../layout.md).

Up: [build plan](index.md).
