---
type: plan
title: "Step 19: the service shape"
---

# Step 19: the `service` shape

- **Builds:** `shapes/service/`, the reusable image workflow, `deploy add-app`, `deploy pin`,
  `deploy propose`, the pin file format, the dependency-bot rule for pins, the path rule.
- **Done when:** a second app of the platform owner's is deployed end to end by the generator; a
  planted escape in a fixture PR is denied in CI and, applied by hand to a test namespace, in the
  cluster; the app repo holds no credential for the platform repo.
- **Test:** `bun test` with fixture repos for all three placements.
- **Eval cases:** `deploy-contract`: asked to release a new version, the agent changes only the
  pin (diff check).
- **Reads:** [section 16](../platform.md).

Up: [build plan](index.md).
