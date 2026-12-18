# Lessons

One file per lesson that changed how the harness works. Each names the rule that holds it in
`enforced_by`, or says in `reason` why none does yet and when to look again (`recheck`); the
`lessons` rule of `check` holds that. The format is in
[the lessons spec](../specs/lessons.md).

- [2026-12-18-a-lesson-needs-a-rule.md](2026-12-18-a-lesson-needs-a-rule.md): a lesson kept only
  as prose is forgotten.
- [2026-12-18-private-names-in-public-files.md](2026-12-18-private-names-in-public-files.md): a
  private detail in a public repository stays in its history.
- [2026-12-18-parallel-merges-collide.md](2026-12-18-parallel-merges-collide.md): pull requests
  that pass alone can collide once merged.
- [2026-12-18-deleted-base-closes-stack.md](2026-12-18-deleted-base-closes-stack.md): deleting a
  branch closes the pull requests stacked on it.
- [2026-12-18-in-counts-inherited-keys.md](2026-12-18-in-counts-inherited-keys.md): `in` counts
  inherited keys.
- [2026-12-18-fixture-scan-allow-list.md](2026-12-18-fixture-scan-allow-list.md): a deny-list of
  host names misses what it does not list.
- [2026-12-18-copies-drift.md](2026-12-18-copies-drift.md): a copied file drifts from its source.

Up: [docs](../index.md).
