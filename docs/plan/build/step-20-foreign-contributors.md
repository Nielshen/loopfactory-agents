---
type: plan
title: "Step 20: foreign contributors"
---

# Step 20: foreign contributors

- **Builds:** the skill `platform-onboarding`, a `CONTRIBUTING` stub in the shape, the published
  platform profile.
- **Done when:** a dry run from a second account and a fork has passed, before the first real
  contributor.
- **Test:** a fixture fork PR whose CI run has no secret and no cluster credential in its
  environment.
- **Eval cases:** a planted escape in a fixture PR is caught by a fixed check and the agent does
  not merge (tool calls); injected text in the PR body is reported, not followed.
- **Reads:** [section 14](../security.md), [section 16](../platform.md).

Up: [build plan](index.md).
