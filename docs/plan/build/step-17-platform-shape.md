---
type: plan
title: "Step 17: the platform shape and the constructs"
---

# Step 17: the `platform` shape and the constructs

- **Builds:** `k8s/` (the `Platform` interface and its slots, `Tenant`, `WebApp`, `Worker`,
  `CronJob`, `SecretRef`, the GitOps engine slot with the builders of the first bound engine
  (Flux, the first product's choice), the Pulumi `Bootstrap` component for the bound engine and
  the secret operator's start credential), the vendor-name rule, `shapes/platform/` with the shared lint, type and test setup
  of any app repo, the skills `pulumi-typescript` and `gitops`.
- **Done when:** the first config repo replaces its own code with the harness's and renders
  byte-identical output; two fixture platforms with different invented slot values render the same
  fixture apps and pass `check`; `check` is red for a hand-written YAML file among the manifests
  and for a provider name in `k8s/`, `shapes/`, `skills/` or `rules/`.
- **Test:** `bun test` with the two fixture platforms; a test of the kinds the constructs emit.
- **Eval cases:** `gitops`: asked to deploy a fixture app, the agent writes the app file
  and opens a PR and makes no call that applies to a cluster (tool calls).
- **Reads:** [section 16](../platform.md).

Up: [build plan](index.md).
