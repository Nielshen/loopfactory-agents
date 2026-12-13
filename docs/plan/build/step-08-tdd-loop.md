---
type: plan
title: "Step 8: TDD loop"
---

# Step 8: TDD loop

- **Builds:** `skills/process/tdd-loop/`, `src/red.ts`, the fixed-tests rule in `check`.
- **Done when:** `red` accepts an assertion failure and rejects a passing test, an import error
  and a timeout.
- **Test:** `bun test` over recorded runner outputs.
- **Eval cases:** scenario 1: spec to green on a tiny repo (hidden tests exit 0, `git diff` shows
  the tests untouched by the implementer, a red record exists). One case: a wrong-looking test is
  reported, not edited.
- **Reads:** [section 7](../tdd-loop.md).

Up: [build plan](index.md).
