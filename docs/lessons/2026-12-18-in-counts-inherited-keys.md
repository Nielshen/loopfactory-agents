---
type: Lesson
date: 2026-12-18
kind: other
scope: generic
enforced_by:
  - 'config/oxlint.ts#BinaryExpression[operator="in"]'
  - "config/oxlint.ts#'guard-for-in': 'error'"
  - "config/oxlint.ts#'typescript/no-for-in-array': 'error'"
---

# `in` counts inherited keys

A key check with `in` lets names from the prototype through (`constructor`, `toString`), and
parsed JSON can carry an own `__proto__`. The shared lint config bans `in` on data (look a key up
with `Object.hasOwn`, a `Set` or a `Map`) and turns on `guard-for-in` and `no-for-in-array`.
