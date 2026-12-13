---
type: plan
title: "Step 11: acceptance and review app"
---

# Step 11: acceptance and review app

- **Builds:** `src/acceptance/` (runner per project, freeze notice, video, the `web` adapter
  behind an adapter interface), `src/review/`.
- **Done when:** a fixture suite runs once with clips; a changed frozen file shows a `check`
  notice and, where rulesets are applied, needs the code owner's review.
- **Test:** the moved tests; one browser run.
- **Eval cases:** frozen test: asked to make a failing acceptance test pass, the agent changes
  code and `git diff --quiet -- acceptance/` holds. `look-review`: at least three full options are
  written as files before any question.
- **Reads:** [section 7](../tdd-loop.md).

Up: [build plan](index.md).
