---
name: code-review
description: Use when asked to review a change, branch or pull request, after implementing a task, and before a merge.
---

# Code review

## Blind first

A review of a branch or pull request goes to a **fresh agent** (the plugin's `reviewer` agent
when it is installed, otherwise any new agent with isolated context), never to the session that
wrote or discussed the change.

- Its prompt carries only where the change is: the branch, its base, the pull request number if
  there is one, and the slug. **No** summary of the intent, the decisions, how it was tested,
  how confident the author is or which issues are known: they anchor the blind pass.
- After the blind pass, a context pass reads the pull request body and plan against the diff.
- Review each pull request of a stack on its own, against its base (the branch below it, or
  `main` for the bottom one): `git diff <base>...HEAD`.
- Review each worker's output after its task, not only at the end.

## What the review produces

- **Findings**, each rated `high` (blocks the merge or needs the owner's decision), `medium`
  (must be fixed or answered before the merge) or `low` (optional), with `file:line` and a
  one-line fix.
- **Risk**: the higher of graph risk and question risk.
  - Graph risk from `loopfactory blast-radius` (and `loopfactory architecture` for new
    connections between parts); a stacked pull request passes `--base` with the branch below.
    A tool that is unavailable or fails means **unknown** risk, said as such, never Low.
  - Question risk: does it touch auth, secrets, input validation or injection surfaces? Does it
    change shared code, public interfaces, stored formats or schemas?
  - Written for a human in two or three sentences: the level, what depends on the changed code,
    and what lowers the risk. What the tools cannot say goes into Findings.

## Reviewer guide

In the context pass, read the pull request's reviewer guide like code: a guide that misstates
the diff is a `medium` finding; jargon or a missing part is `low`.
