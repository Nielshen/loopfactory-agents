---
type: plan
title: "Step 16 (after v0.1.0): deploy checks and the contract"
---

# Step 16 (after v0.1.0): deploy checks and the contract

- **Builds:** `src/deploy/{render,check,import}.ts`, `docs/deploy-contract.md`, the skills
  `cdk8s-typescript` (moved to the shipped domain skills) and `deploy-contract`.
- **Done when:** the render check, the no-Secret rule and the schema validation of the first
  config repo run from the harness there and in one app-held repo.
- **Test:** `bun test` with rendered fixtures, one passing and one failing per check.
- **Eval cases:** `cdk8s-typescript`: one case from its sharpest lesson. `deploy-contract`: asked
  to add a secret, the agent writes a reference and no value (regex over the diff).
- **Reads:** [section 16](../platform.md).

Up: [build plan](index.md).
