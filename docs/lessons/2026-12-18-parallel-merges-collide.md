---
type: Lesson
date: 2026-12-18
kind: process
scope: generic
enforced_by:
  - src/stack/merge-check.ts#export async function checkMergeResult
  - src/stack-merge.test.ts#a merge result that fails check stops before the merge
---

# Pull requests that pass alone can collide once merged

Pull requests checked in parallel each passed `check` on their own base, and the default branch
turned red after they merged: a file was pushed past the 800-line limit three times in one day,
a fixture's pin broke once, and two changes conflicted in meaning without a textual conflict.
A check of each branch alone cannot see what only the combination does.

`loopfactory stack merge` therefore runs `check` on the pull request merged into the current
`main` whenever another pull request merged since its base, and stops before the merge when that
fails, as a merge queue would.
