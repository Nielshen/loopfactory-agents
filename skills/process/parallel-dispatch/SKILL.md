---
name: parallel-dispatch
description: Use when two or more tasks are ready at once, to decide which run as parallel agents and which in order.
---

# Parallel dispatch

1. **Independent** means: no shared file and neither needs the other's result (in a plan: disjoint
   `files`, no `depends_on` between them; `loopfactory plan check` prints them as one wave).
2. Independent tasks go to **one agent each, all dispatched in the same message**, even when
   each is small: one Agent call per task, never two tasks in one call. At most three at once
   (`loopfactory plan check --cap <n>` sizes the waves).
3. A task that depends on another is **not** dispatched beside it: do the pair in order, in one
   agent or yourself, and start the second only after the first is done.
4. Each brief is self-contained, because an agent sees nothing of this session: goal, the files
   it owns, the interface, how to verify, what to report. It names only its own task; of the
   others, at most the files it must not touch.
5. Agents sharing one worktree never switch branches, stash or commit; the dispatching session
   owns the branch. Overlapping files mean the plan is wrong: stop and fix the plan.
6. Review each result, then verify the integrated whole.
