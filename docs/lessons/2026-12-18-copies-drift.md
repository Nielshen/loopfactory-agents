---
type: Lesson
date: 2026-12-18
kind: duplication
scope: generic
enforced_by:
  - src/check/copies.ts#export async function checkCopies
  - src/check/copies.test.ts#a drifted copy fails with the first differing line
---

# A copied file drifts from its source

Two copies of the same code, kept by hand, differed after a change reached only one of them.
Only a byte comparison in `check` notices it before a reader does: the `copies` rule compares
each pair declared in `copies` of `harness.config.ts`, byte for byte or outside the regions its
source marks as the copy's own (`lf:own-begin` / `lf:own-end`).
