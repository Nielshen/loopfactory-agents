---
type: Lesson
date: 2026-12-18
kind: process
scope: generic
enforced_by:
  - src/stack/delete-branch.ts#async function deleteBranchUnlessStacked
  - src/stack.test.ts#refuses a base with an open PR stacked on it until that PR is retargeted
---

# Deleting a branch closes the pull requests stacked on it

GitHub closes every open pull request whose base branch is deleted, and a closed one cannot be
reopened onto a branch that no longer exists. A merged branch deleted while others were stacked
on it closed them.

`loopfactory stack delete-branch <branch>` deletes a branch on GitHub only while no open pull
request is stacked on it; otherwise it refuses and names the `gh pr edit --base` that retargets
each one first. Only that path is guarded: a raw `git push --delete`, `gh api -X DELETE` or
`gh pr merge --delete-branch` still closes the stacked pull requests.
