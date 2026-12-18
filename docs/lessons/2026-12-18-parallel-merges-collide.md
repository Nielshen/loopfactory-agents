---
type: Lesson
date: 2026-12-18
kind: process
scope: generic
not_enforced: true
reason: >-
  The rule is planned, not built: before a merge, `check` (at least lint and the file-size
  rule) runs on the pull request merged into the current default branch, as a merge queue
  would. Until then, run the full check on the default branch after every two or three merges.
recheck: 2027-01-31
---

# Pull requests that pass alone can collide once merged

Pull requests checked in parallel each passed `check` on their own base, and the default branch
turned red after they merged: a file was pushed past the 800-line limit three times in one day,
a fixture's pin broke once, and two changes conflicted in meaning without a textual conflict.
A check of each branch alone cannot see what only the combination does.
