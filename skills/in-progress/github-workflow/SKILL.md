---
name: github-workflow
description: Use when committing, creating a branch, pushing, opening or updating a pull request, or stacking pull requests.
---

# GitHub workflow

## Branches

1. Never commit on `main` (or `master`, or any branch the repo protects). Before the first
   commit, check the current branch; on `main`, create a feature branch first.
2. Name it `<type>/<issue>-<short-description>` (`feat/`, `fix/`, `docs/`, `chore/`; the issue
   number when there is one). A stack of pull requests adds the task: `<type>/<issue>-<slug>-t<k>`.
3. Never force-push, never rebase a pushed branch. Bring changes in with `git merge`.
4. Commit only what the task changed; read the staged diff before the commit.

## Commits and pull requests

- Conventional Commits: `type(scope): subject`, types `feat`, `fix`, `docs`, `chore`, `refactor`,
  `test`, `perf`, `ci`, `build`. The pull request title follows the same form: the squash commit
  takes it.
- Push the feature branch and open the pull request with `gh pr create`; never push to `main` and
  never merge into it directly. Squash merge only.
- Open it as a draft while work goes on and mark it ready once, when the work is done and the
  full check passed.
- The pull request body has a Summary, a Findings section and the handoff (loop state); write
  the handoff with `loopfactory handoff --write`.
- Closing keywords (`closes`, `fixes`, `resolves` before `#N`) only in the pull request that
  really closes the issue, and never in a sentence about another PR: GitHub acts on them anyway.
- Pipe nothing after `git push` or a test run (`| grep`): the pipe reports the filter's exit code,
  so a rejected push looks like a success.

## Stacks

A multi-task issue is a stack: one small pull request per plan task, each based on the branch of
the task below it, the first on `main`. Keep working on top without waiting for merges.

- A fix to a lower pull request is committed on its branch, then carried up with
  `loopfactory stack restack` (merges each branch into the one above it, no force).
- Merge only bottom-up, with `loopfactory stack merge <n>`; a pull request that is hard to
  reverse waits for the owner (`handoff`, step 5). Merging a higher pull request by hand lands
  it in its parent branch, not in `main`.
- Never delete a stack branch by hand before its pull request is merged: that closes it.

## CI

Push, report the run link and move on: do not poll a pipeline unless asked or fixing it. Cancel
runs that a newer push of yours replaced.

## When `gh` is not logged in

Say so and stop; never guess or search for credentials.
