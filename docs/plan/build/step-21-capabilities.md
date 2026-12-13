---
type: plan
title: "Step 21: capabilities with the infra operator and in-cluster operators"
---

# Step 21: capabilities with the infra operator and in-cluster operators

- **Builds:** capability constructs for in-cluster services (first `Postgres`, as the resource of
  the operator the platform binds) and for outside resources (first `Bucket`, as resources of the
  infra operator the platform binds; first the Pulumi Kubernetes Operator, the first product's
  choice); the infra operator slot; the `check` rule against XRDs and Compositions.
- **Done when:** two fixture platforms bind the same capability to different invented providers
  and infra operators, and the app file is the same in both; `check` is red for an XRD or a Composition in the rendered
  output; one capability runs on the first cluster.
- **Test:** `bun test` with the fixture platforms; schema validation of the infra operator's
  resources.
- **Eval cases:** asked for a database for a fixture app, the agent adds one construct call and no
  raw resource of the infra operator (diff check).
- **Reads:** [section 16](../platform.md).

Up: [build plan](index.md).
