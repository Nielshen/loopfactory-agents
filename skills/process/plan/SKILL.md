---
name: plan
description: Use when a spec is ready and its work must be split into tasks before any worker starts.
---

# Plan

The plan is the file `docs/specs/<slug>.plan.yaml`, next to the spec `docs/specs/<slug>.md`,
written before any worker starts. Exactly these six keys per task:

```yaml
tasks:
  - id: T1
    goal: Stored items keep their order
    files: [src/store/order.py, test/test_order.py]
    depends_on: []
    interface: "sort_items(items: list[Item]) -> list[Item]"
    covers: [AC-1, AC-2]
```

1. Read the spec and the code it touches. Every acceptance sentence (`AC-<n>`) is in the
   `covers` of at least one task.
2. A task is one small pull request: its goal, every file it creates or changes (tests
   included), the interface the others and the test writer build against, the sentences it
   covers.
3. Two tasks that share a file must depend on each other in `depends_on`, else they would run
   in parallel and conflict. Split work by file so that most tasks stay independent.
4. Run `loopfactory plan check <slug>` and fix the plan until it exits 0. It prints the waves:
   the tasks that may run in parallel.
5. Planning changes no source file. Report the waves and any open question.

An experiment page in the light lane (`plan-first`) gets no plan file.
