---
type: plan
title: "Step 2b: own lint rules, the step-down fixer, the move-only verifier"
---

# Step 2b: own lint rules, the step-down fixer, the move-only verifier

- **Builds:** `src/lint-rules/` with every own rule of the spec and its shared helpers; the rule
  test harness that runs the real Oxlint binary; the config test for restricted imports;
  `src/step-down-fix.ts`; `src/moved-only.ts` (`loopfactory moved-only`); the helpers `layers`,
  `zone`, `restrict` and `loosen` of `@nielshen/loopfactory/oxlint` and the `base()` options of [section 4.2](../coding-standards.md#42-the-exports)
  (`importStyle`, `layers`, `loosened`), which [step 2a](step-02a-check.md) left out because they need the own rules;
  pulled forward from [step 7](step-07-setup-placement.md): `src/check/baseline.ts` (the lint baseline of [section 4.3](../coding-standards.md#43-new-repo-existing-repo)) and
  `src/check/loosened.ts` (prints every `loosen()` with its reason).
- **Done when:** each rule passes the valid and invalid examples of its spec section through
  Oxlint itself; fixers leave the examples marked "no fix" untouched; the step-down fixer brings a
  fixture file into order and the verifier accepts it; the verifier rejects a fixture where one
  token inside a moved function changed; the harness's own source passes all rules; on a fixture
  repo `check --baseline` writes the file, a raised count is red, a lower one asks for
  `--prune`, and a count grown against the base branch is red unless the harness pin moved.
- **Test:** `bun test` with a generous timeout per case, UTC as the fixed timezone.
- **Eval cases:** none, code only.
- **Reads:** [section 4](../coding-standards.md).

Up: [build plan](index.md).
