# 18. Build plan

One PR per step unless stated. Tools moved from the predecessor harness come with their tests and
are scrubbed ([section 13](../open-source.md)). Evals come at [step 3](step-03-evals.md), directly after the base structure, so every later
step that adds skill or agent text goes through red and green, and `check` enforces it from then
on. **v0.1.0 is the state after [step 14](step-14-domain-skills.md).**

Each step is one file. An implementer reads its step and the sections the step links, nothing
else.

- [Step 1](step-01-skeleton.md): skeleton and server rules.
- [Step 2a](step-02a-check.md): `check`, shared configs, the docs rule.
- [Step 2b](step-02b-lint-rules.md): own lint rules, the step-down fixer, the move-only verifier.
- [Step 2c](step-02c-sandbox.md): the sandbox for foreign code.
- [Step 3](step-03-evals.md): eval runner, first case, prompt TDD.
- [Step 4](step-04-usage.md): usage counting.
- [Step 5](step-05-shared-skills.md): shared process skills, scrubbed.
- [Step 5b](step-05b-context-budget.md): baseline context budget.
- [Step 6](step-06-agents.md): four agents.
- [Step 7](step-07-setup-placement.md): setup, placement, new-app, the first shape.
- [Step 8](step-08-tdd-loop.md): TDD loop.
- [Step 9](step-09-planning.md): planning and parallel work.
- [Step 10](step-10-stack-handoff.md): stack upkeep and handoff.
- [Step 11](step-11-acceptance-review.md): acceptance and review app.
- [Step 12](step-12-metrics-selfcheck.md): metrics and self-check.
- [Step 13](step-13-quality-tools.md): quality tools.
- [Step 14](step-14-domain-skills.md): signed v0.1.0; domain skills deferred.
- [Step 15](step-15-migrate-go-public.md): migrate the first two apps, then go public.
- [Step 16](step-16-deploy-checks.md): deploy checks and the contract.
- [Step 17](step-17-platform-shape.md): the `platform` shape and the constructs.
- [Step 18](step-18-security-rules.md): the security rule catalog and Kyverno.
- [Step 19](step-19-service-shape.md): the `service` shape.
- [Step 20](step-20-foreign-contributors.md): foreign contributors.
- [Step 21](step-21-capabilities.md): capabilities with the infra operator and in-cluster operators.
- [Step 22](step-22-toolchains.md): proposed; `check` runs the toolchain modules, Rust first, then Bun.
- [Carried-over functions](carried-over.md): every function of the predecessor harness with its
  new place and step.

**Steps [16](step-16-deploy-checks.md) to [21](step-21-capabilities.md) (after v0.1.0): platform and deploy.** Each is one PR, extracted from code that already runs: none starts before a first config repo,
built by hand, runs a cluster. No test in these steps needs a cluster.

Later, each when needed: previews for platform-held apps, a controller that writes pins from
inside the cluster, signed OCI bundles of rendered manifests for other clusters with an
image-verification rule, splitting the constructs into their own package.

Up: [plan](../index.md).
