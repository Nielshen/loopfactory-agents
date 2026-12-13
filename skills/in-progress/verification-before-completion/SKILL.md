---
name: verification-before-completion
description: Use before saying a task is done or works, before a commit, and before marking a pull request ready.
---

# Verify before completion

Never say that something is done or works without having run the checks after the last change.

1. After the last edit, run the checks that cover it: in a loopfactory product
   `loopfactory check --changed`; elsewhere the repo's own test or check command (its README,
   package scripts, Makefile or test files say which). Read the result.
2. A failing check is fixed before the answer. If it cannot be fixed within the task, the answer
   says so plainly: never hand over a broken state as done.
3. The answer states what was verified (the command and pass or fail) and what was not.
4. Confirm the change matches the task or plan and nothing unrelated changed (`git diff`).
5. Before a pull request is marked ready: the full `loopfactory check` and
   `loopfactory handoff --check` pass. A ready pull request's CI result is read once and what it
   reports is fixed.
6. For parallel work, verify the integrated result, not only each worker's part.
