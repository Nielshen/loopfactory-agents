---
type: Lesson
date: 2026-12-18
kind: process
scope: generic
not_enforced: true
reason: >-
  The rule is planned, not built: the handoff and stack tools refuse to delete a branch while
  open pull requests are stacked on it. Until then, retarget the pull requests stacked on a
  branch before deleting it.
recheck: 2027-01-31
---

# Deleting a branch closes the pull requests stacked on it

GitHub closes every open pull request whose base branch is deleted, and a closed one cannot be
reopened onto a branch that no longer exists. A merged branch deleted while others were stacked
on it closed them.
