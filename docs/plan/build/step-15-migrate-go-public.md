---
type: plan
title: "Step 15: migrate the first two apps, then go public"
---

# Step 15: migrate the first two apps, then go public

- **Builds:** one PR per app, in the app's repo: pin the plugin, write the `product` block and
  `projects`, delete replaced scripts, hooks and skill copies, run `setup`, fix the docs gaps the
  new rule lists, switch lint and format to the shared configs (per rule: fix, record in
  `lint-baseline.json`, or loosen with a reason; one reformat commit), replace the CI and Renovate
  config by the stubs, remove the replaced packages. No repos are merged or moved.
- **Done when:** each app's `check` is green; every loosening and the baseline size are listed in
  its PR; the old linter, formatter, commit linter and second compiler are removed (or the named
  fallback is declared); one real task has gone through the loop in each app. Then the scrub
  review of this repo passes, the decision of [section 14.1](../security.md#141-open-decision-maintainer-and-agents-on-the-public-repo) is taken and set up, `rulesets apply`
  succeeds and the repo is made public.
- **Test:** the app's lint and one acceptance suite.
- **Eval cases:** none new. `usage` starts counting in both apps; the first deletion review is due
  30 days later.
- **Reads:** [section 13](../open-source.md), [section 14](../security.md).

Up: [build plan](index.md).
