---
type: Lesson
date: 2026-12-18
kind: process
scope: generic
enforced_by:
  - src/handoff/body-check.ts#LESSON_FORM
  - src/check/lessons.ts
---

# A lesson kept only as prose is forgotten

A `Friction:` line or a lesson note that names no rule changes nothing: the next agent makes the
same mistake. Each `Lesson:` line of a handoff names the rule that holds it, or the reason no
rule can, and each lesson here names its rule in `enforced_by`. The `pr-body` and `lessons`
rules of `check` refuse a lesson without either, and a lesson whose rule is deleted.
