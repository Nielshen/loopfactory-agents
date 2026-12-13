---
type: plan
title: "Step 3: eval runner, first case, prompt TDD"
---

# Step 3: eval runner, first case, prompt TDD

- **Builds:** the runner spike of [9.6](../evals.md#96-runner-and-case-format); `src/eval.ts` (`red`, `green`, `--changed`, 3-of-3, Δ,
  records), `src/check/prompt-tdd.ts`, `evals/lib/`, `evals/cases/no-foreground-sleep/`,
  `evals/history.jsonl`.
- **Done when:** the first case has a red or a counter-check record on the empty plugin; a fixture
  PR that edits a skill without a case, with a stale hash or with 2 of 3 green turns `check` red.
- **Test:** `bun test` of the tag mapping, the hash rule and the config generator; one live run of
  the first case.
- **Eval cases:** `no-foreground-sleep`. If red, its rule is the first text added under the cycle.
  If it passes unaided, that is recorded and no rule is written.
- **Reads:** [section 9](../evals.md).

Up: [build plan](index.md).
