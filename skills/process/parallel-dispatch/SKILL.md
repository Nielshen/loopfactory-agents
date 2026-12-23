---
name: parallel-dispatch
description: Required in the main session before the first tool call of any task (fix, feature, investigation, test run); it hands the work to agents.
---

# Parallel dispatch

The main session plans, decides, talks to the owner, dispatches, integrates and merges. It hands
execution to agents, even a single task, such as an investigation or a test run, and runs no tests
itself. It acts itself only for one or two quick lookups, a one-line fix, or a step that needs the
owner's live approval.

1. **Independent** means: no shared file and neither needs the other's result (in a plan: disjoint
   `files`, no `depends_on` between them; `loopfactory plan check` prints them as one wave).
2. Independent tasks go to **one agent each, all dispatched in the same message**, even when
   each is small: one Agent call per task, never two tasks in one call. At most three at once
   (`loopfactory plan check --cap <n>` sizes the waves), and fewer when the machine says so.
3. Before each wave, run `loopfactory machine`. On `throttle`, start at most the number of agents it
   names; on `stop`, start none: let the running ones finish, run `loopfactory machine --leftovers`
   and `--leftovers --clean`, then ask again. Clean up the same way after merges.
4. A task that depends on another is **not** dispatched beside it: the pair goes to one agent,
   which does them in order.
5. Each brief is self-contained, because an agent sees nothing of this session: goal, the files
   it owns, the interface, how to verify, what to report, and that it removes its worktree and
   build output when it is done. It names only its own task; of the others, at most the files it
   must not touch.
6. Agents sharing one worktree never switch branches, stash or commit; the dispatching session
   owns the branch. Overlapping files mean the plan is wrong: stop and fix the plan.
7. Review each result; an agent verifies the integrated whole.

## Messages to the owner

The owner reads only your last message, often hours later, and must see at once whether they are
needed. So a turn's last message begins with the words of its state and the main fact, in the
owner's language; only a heading that the project's own rules require stands before them:

- `Decision needed (Q1):` while a question of yours blocks work, also when the turn was started by
  a background result: the open question first, the new result below it.
- `Problem:` when something broke (`Problem, decision needed (Q1):` for both): its effect, the
  cause if known, the state now, the next step.
- `Nothing needed:` otherwise. A background result that changes nothing for the owner gets this
  one line.

Below it, without empty parts: the decision, what is done and how it was checked, what comes next.

- A question keeps its number, never reused, and holds the choice in plain words, the options, your
  recommendation with its reason, and what happens without an answer. Repeated, it is one line. One
  that blocks nothing goes to the end, as open.
- Only the owner's own message answers a question, never a background result or an agent's report.
  Silence is no yes to a deletion, a secret, money or production; carry on with everything else.
- The owner saw none of the work: full sentences, no terms you made up, a name beside every number.
- A simple question or small talk gets a plain answer, without the state.
