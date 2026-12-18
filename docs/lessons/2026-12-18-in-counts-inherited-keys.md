---
type: Lesson
date: 2026-12-18
kind: other
scope: generic
not_enforced: true
reason: >-
  The rule is planned, not built: the shared lint config bans the `in` operator outside class
  instances (use `Object.hasOwn`, a `Set` or a `Map`) and turns on `guard-for-in` and
  `no-for-in-array`. Until then, a review looks for `in` on parsed data.
recheck: 2027-01-31
---

# `in` counts inherited keys

A key check with `in` lets names from the prototype through (`constructor`, `toString`), and
parsed JSON can carry an own `__proto__`. A guard over untrusted data must check own keys only and
refuse `__proto__`, `constructor` and `prototype`.
