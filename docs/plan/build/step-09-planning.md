---
type: plan
title: "Step 9: planning and parallel work"
---

# Step 9: planning and parallel work

- **Builds:** `src/{plan,stack,worktree,slot}.ts`, `skills/process/{plan,parallel-dispatch}/`.
- **Done when:** `plan check` rejects overlapping files and cycles and prints capped waves;
  `stack init` creates branches, worktrees and the right PR bases; a slot taken in one fixture
  repo blocks the same slot in a second one.
- **Test:** `bun test` with plan fixtures and temp git repos.
- **Eval cases:** `plan`: the planner's file makes `plan check` exit 0. `parallel-dispatch`: two
  independent tasks are dispatched as two agent calls, a dependent pair is not. Scenario 2: a
  two-task stack.
- **Reads:** [section 8](../planning.md).

Up: [build plan](index.md).
