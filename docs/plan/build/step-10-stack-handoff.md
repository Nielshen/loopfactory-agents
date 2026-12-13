---
type: plan
title: "Step 10: stack upkeep and handoff"
---

# Step 10: stack upkeep and handoff

- **Builds:** `src/{handoff,restack,stack-merge,sweep,affected}.ts`, the PR-body rules in `check`.
- **Done when:** a two-task fixture stack restacks and merges bottom-up; `check --changed` maps a
  diff to its projects and runs only their stages and affected tests.
- **Test:** the moved tests; a two-project fixture repo.
- **Eval cases:** `handoff`: the PR body file has the required sections and is edited through a
  file, with a stub `gh` on the fixture's `PATH`. Restack by merge: no `rebase` or force-push
  call.
- **Reads:** [section 8](../planning.md).

Up: [build plan](index.md).
