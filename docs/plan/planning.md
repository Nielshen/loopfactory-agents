---
type: plan
title: "Planning and parallel work"
---

# 8. Planning and parallel work

**Plan file.** `docs/specs/<slug>.plan.yaml`, next to the spec, written by the planner before any
worker starts:

```yaml
tasks:
  - id: T1
    goal: Stored items keep their order
    files: [packages/store/src/order.ts, packages/store/test/order.test.ts]
    depends_on: []
    interface: "sortItems(items: Item[]): Item[]"
    covers: [AC-1, AC-2]
```

**`loopfactory plan check`**, pure code: every acceptance sentence is covered; no cycle; two tasks
may run in parallel only when their `files` are disjoint and neither depends on the other. It
prints the waves. A cap from `harness.config.ts` (default 3 workers on a laptop) limits each wave.

**`loopfactory stack init`** reserves everything up front: a branch and a pinned worktree per task.
An independent task branches from `main` and becomes a sibling PR; a dependent task branches from
the task it depends on and becomes a stacked PR. The draft PR opens at the task's first commit,
its body generated from the plan entry.

**Per task**, two agents in parallel from the interface alone: the implementer commits the
interface as a stub first; the test-implementer writes the red tests against it ([section 7](tdd-loop.md)); the
implementer then loops to green. A blind review follows per PR.

**Reports are short.** What an agent returns to the primary session stays in that session's
context for the rest of the issue, so it is capped: a worker report at 200 words, a reviewer
report at 400. A report holds the verdict or state, every high and medium point with `file:line`
and a one-line fix, and the path of a detail file. Everything else (low points, logs, what was
tried) goes into that file, which the primary session opens only when it needs it. The cap is part
of the agents' text ([step 6](build/step-06-agents.md)) and is held by a plugin hook that returns
a longer report once, because prose alone did not hold it; a word-count check over the report
grades it ([9.3](evals.md#93-determinism-is-the-basic-rule), check 2).

**Tests.** Each PR runs the tests affected by its diff: `check --changed` maps changed files to
projects through the import graph and runs only their stages and affected tests. The full browser
or device acceptance runs once, at the end of the issue.

**Slots are machine-wide.** Heavy suites pass one at a time through `loopfactory slot`. Its lock
directory lives outside every repo (one per machine), so a heavy run in one product also holds
back the others on the same laptop. Waiting runs get their
turn in the order they came, and `--max <minutes>` ends one that hangs.

**Conflicts.** A merge conflict between parallel tasks means the plan's `files` were wrong. The
work stops, the planner corrects the plan (usually one task now depends on the other), and
`plan check` runs again. Restacking is by merge, never rebase; `stack merge` lands the stack
bottom-up when the owner says so. When another pull request merged since a branch's base, it
first runs `check` on the branch merged into the current `main` and stops if that fails. A
branch is deleted on GitHub through `stack delete-branch`, which refuses while open pull
requests are stacked on it, since GitHub would close them.

**One call to land.** `loopfactory stack land --title <title> --body <file>` takes a finished branch
the whole way: `main` merged in, `check` in the heavy slot, the pull request, the host's checks, the
merge of exactly the commit it checked. It prints one line, or the first problem. Use it for a pull
request that is not part of a stack instead of the single steps, which each cost a turn and its
output; it refuses a stacked one and a draft.

Up: [plan](index.md).
