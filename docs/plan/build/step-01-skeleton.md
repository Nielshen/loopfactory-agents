---
type: plan
title: "Step 1: skeleton and server rules"
---

# Step 1: skeleton and server rules

- **Builds:** `.claude-plugin/`, `package.json`, `CODEOWNERS`, `src/rulesets.ts` (apply, `--check`,
  the plan detection of [section 14](../security.md)), `.github/workflows/check.yml` as a reusable workflow
  (`workflow_call`, read-only, pinned SHAs) that the harness's own CI calls,
  `renovate/default.json` that the harness's own `renovate.json` extends.
- **Done when:** the plugin loads with `--plugin-dir`; `rulesets apply` either applies the rules or
  reports the deferral with its reason; where rules are applied, a PR without a green `check`
  and `trust-gate` cannot merge, and `trust-gate` waits for the owner's approval on a foreign PR. How agents are kept from merging foreign work on the public repo is the open
  decision of [section 14.1](../security.md#141-open-decision-maintainer-and-agents-on-the-public-repo); it is set up before the public switch ([step 15](step-15-migrate-go-public.md)), not in this step.
- **Test:** `claude plugin validate . --strict`; `bun test` of the ruleset module against recorded
  API answers, incl. the plan refusal; `rulesets --check` against the live repo; one green CI run
  through the reusable workflow.
- **Eval cases:** none, no prompt text yet.
- **Reads:** [section 3](../layout.md), [section 5](../inheritance.md), [section 14](../security.md).

Up: [build plan](index.md).
