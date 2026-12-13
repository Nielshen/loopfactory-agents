---
type: plan
title: "Step 6: four agents"
---

# Step 6: four agents

- **Builds:** `agents/{planner,implementer,test-implementer,reviewer}.md`. Implementer and
  test-implementer report through `worker-report` (at most 200 words); the reviewer's text carries
  its own cap of 400 words: verdict, high and medium points with `file:line` and a one-line fix,
  and the path of `review.json` for everything else ([section 8](../planning.md)).
- **Built (2026-12-04):** implementer, test-implementer and reviewer, and the report cap as a
  plugin `SubagentStop` hook (`hooks/report-cap.ts`), because the cap in prose failed the
  reviewer's case once in 3. An agent ships only where its case shows Δ > 0 or where the plan
  needs it for isolation (the blind reviewer, and the two workers that build from the interface
  alone, [section 8](../planning.md)). The planner is **not shipped**: its case passed 3 of 3
  without it, twice; the case stays as a regression case. Per-agent results:
  [agent baselines](../../spikes/agent-baselines.md).
- **Done when:** the shipped agents are listed; the reviewer receives only branch and base.
- **Test:** `check`; the cases.
- **Eval cases:** reviewer: 10 seeded diffs and 2 clean ones, graded by a script over
  `review.json`. Planner: its plan file parses and covers every sentence of the fixture spec.
  Report cap: on a seeded diff with more than ten findings the reviewer's final answer has at
  most 400 words and names the detail file; a longer report fails (word-count grader). The same
  grader with 200 words runs on the worker cases. Implementer and test-implementer: with [step 8](step-08-tdd-loop.md).
- **Reads:** [section 8](../planning.md), [section 9](../evals.md).

Up: [build plan](index.md).
