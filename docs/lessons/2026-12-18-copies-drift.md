---
type: Lesson
date: 2026-12-18
kind: duplication
scope: generic
not_enforced: true
reason: >-
  The rule is planned, not built: a `copies` rule in `check` requires a declared copy to be
  byte-identical to its source outside regions marked as its own. Until then, a test per copy
  compares the two.
recheck: 2027-01-31
---

# A copied file drifts from its source

Two copies of the same code, kept by hand, differed after a change reached only one of them.
Only a byte comparison in `check` notices it before a reader does.
