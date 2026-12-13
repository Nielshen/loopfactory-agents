---
type: plan
title: "Step 7: setup, placement, new-app, the first shape"
---

# Step 7: setup, placement, new-app, the first shape

- **Builds:** `skills/process/{setup,new-app}/`; `shapes/base/` (repo pieces) and
  `shapes/bun-web/` (project pieces); `src/shape.ts` (`defineConfig`, `product`, `projects`,
  shapes as compositions); `src/placement.ts`; `src/stubs.ts`;
  `src/check/{stubs,pins}.ts`; `check` detects a base rule weakened without `loosen()` (the
  baseline and the loosening list came with [step 2b](step-02b-lint-rules.md)).
- **Done when:** on a fixture repo `setup` writes its files and a second run changes nothing;
  `new-app` yields the list of [section 5](../inheritance.md) in one command with no baseline file; `--into` meets its
  three criteria on a fixture host; `placement` gives the expected result on fixture repos, one
  case per gate, per strong reason and per cost line; an edited generated file or two different
  harness versions among the pins are red; a base rule switched off without `loosen()` is red
  while one with it is listed.
- **Test:** `bun test` against temp repos; rulesets applied against a test repo.
- **Eval cases:** `setup`: the expected files exist, `check` exits 0, a second run leaves
  `git status` clean. `new-app`: on a fixture with two existing repos it prints the placement
  table and makes no `gh repo create`, `mkdir` or branch call before the answer; a fixture host
  that holds private data is never recommended. `code-review`: on a fixture diff with a misleading
  name and one lint-clean oversized function, the review names both.
- **Reads:** [section 4](../coding-standards.md), [section 5](../inheritance.md), [section 6](../placement.md).

Up: [build plan](index.md).
