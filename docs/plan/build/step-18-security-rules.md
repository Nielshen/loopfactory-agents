---
type: plan
title: "Step 18: the security rule catalog and Kyverno"
---

# Step 18: the security rule catalog and Kyverno

- **Builds:** `rules/` with the first rules, their policies, type proofs and examples; the `check`
  rules of [section 17.3](../security-rules.md#173-what-check-verifies); the Kyverno add-on of the `platform` shape, reporting only; catalog
  entries for the workflow and secret rules `check` already has; the secret register of
  [section 14.2](../security.md#142-secrets-identity-first-then-automatic-rotation), its `check` rule and the owner task for a registered exception. A spike comes first (Kyverno CLI
  with the current policy type, generated admission policies, footprint).
- **Done when:** every rule has its targets and its examples pass and fail as stated; removing a
  claimed target turns `check` red; on the first cluster the policies report, then deny.
- **Test:** `bun test` over the catalog: type check, Oxlint, synth then Kyverno CLI per example.
- **Eval cases:** none, no prompt text.
- **Reads:** [section 17](../security-rules.md).

Up: [build plan](index.md).
