---
type: plan
title: "Pillar: the test-driven loop"
---

# 7. Pillar: the test-driven loop

Skill `tdd-loop`, used by every change with logic or risk. A bug fix starts with one failing test
that reproduces it. Prose and config corrections are exempt (prompt text in `skills/` and
`agents/` is not prose in this sense: [section 9](evals.md) applies to it).

1. **Sentences to tests.** The test-implementer writes the tests from the acceptance sentences and
   the task's interface only, in a fresh context.
2. **Red for the right reason.** `loopfactory red` runs the new tests before any implementation
   exists. Each must fail, and fail on an assertion: a test that passes, cannot be imported, does
   not compile or times out is rejected. The result (test, failure message) goes into the PR:
   `loopfactory red --spec <slug> --task <T#> <test file>...` appends it to
   `docs/specs/<slug>.red.jsonl`, each test file pinned by its git blob id, and prints it as
   Markdown.
3. **Loop to green.** The implementer runs the tests, changes code, and repeats until all pass,
   then runs the full check. It does not stop at "mostly works".
4. **Tests stay fixed.** `check` is red when an implementer commit changes the task's tests. A test
   the implementer believes is wrong goes back to its author with the reason. The task's tests are
   the files of the red records the branch adds, with the snapshot file and the test helpers and
   fixtures each test imports; the first record of a file binds it, the newest gives the verdict.
   Red records only grow, and no implementer commit touches them. Fail-closed: after the red run,
   every commit that changes a bound file carries the trailer `Loopfactory-Role: test-implementer`,
   and a change made in a merge commit is red too.
5. **Stall, not budget.** Cost alone does not end the loop. It stops when three iterations in a row
   turn no further test green, and then reports what was tried instead of weakening a test.
6. **Then blind review**, and the slow acceptance suites once at the end of the issue.

**Frozen acceptance tests.** An acceptance suite on `main` is not changed to make code pass. This
is enforced by a code-owner review on `acceptance/` and a notice in `check` that names every
changed frozen file; no local hook asks before the edit.

Up: [plan](index.md).
