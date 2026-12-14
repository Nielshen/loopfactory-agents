---
name: parallel-dispatch
description: Required before your first tool call on any task (fix, feature, investigation, test run); the main session hands the work to agents.
---

# Parallel dispatch

The main session plans, decides, talks to the owner, dispatches, integrates and merges. It hands
execution to agents, even a single task: investigations, builds, test runs, deploy watches and
multi-file edits. It acts itself only for one or two quick lookups, a one-line fix, or a step that
needs the owner's live approval. While agents run, it gives the owner short status lines and
answers new messages.

1. **Independent** means: no shared file and neither needs the other's result (in a plan: disjoint
   `files`, no `depends_on` between them; `loopfactory plan check` prints them as one wave).
2. Independent tasks go to **one agent each, all dispatched in the same message**, even when
   each is small: one Agent call per task, never two tasks in one call. At most three at once
   (`loopfactory plan check --cap <n>` sizes the waves).
3. A task that depends on another is **not** dispatched beside it: the pair goes to one agent,
   which does them in order.
4. Each brief is self-contained, because an agent sees nothing of this session: goal, the files
   it owns, the interface, how to verify, what to report. It names only its own task; of the
   others, at most the files it must not touch.
5. Agents sharing one worktree never switch branches, stash or commit; the dispatching session
   owns the branch. Overlapping files mean the plan is wrong: stop and fix the plan.
6. Review each result, then verify the integrated whole.
