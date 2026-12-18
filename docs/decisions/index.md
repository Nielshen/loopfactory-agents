# Decisions

- [0001-plugin-and-cli.md](0001-plugin-and-cli.md): a Claude Code plugin with a CLI, no MCP
  server.
- [0002-evals-as-tdd-for-prompts.md](0002-evals-as-tdd-for-prompts.md): prompt text changes test
  first, with deterministic graders and a runner-independent case format.
- [0003-oxlint-oxfmt-knip.md](0003-oxlint-oxfmt-knip.md): the code tools and the main rule
  choices.
- [0004-repo-per-product-with-placement.md](0004-repo-per-product-with-placement.md): one repo
  per product, and the rule for placing a new app.
- [0005-enforcement-check-and-rulesets.md](0005-enforcement-check-and-rulesets.md): one check,
  server rules and a single local hook.
- [0006-deploy-through-a-config-repo.md](0006-deploy-through-a-config-repo.md): GitOps deployment
  through a separate config repo.
- [0007-platform-tooling.md](0007-platform-tooling.md): the platform's tools are prescribed and
  written in TypeScript; Crossplane only as Managed Resources behind cdk8s constructs.
- [0008-security-rule-catalog.md](0008-security-rule-catalog.md): one security rule catalog with
  three enforcement targets.
- [0009-vm-sandbox-for-foreign-code.md](0009-vm-sandbox-for-foreign-code.md): foreign code runs in
  a container, on macOS one virtual machine per run.
- [0010-gitops-engine-and-infra-operator-as-slots.md](0010-gitops-engine-and-infra-operator-as-slots.md):
  the GitOps engine and the infra operator are `Platform` slots; the first product bound Flux and
  the Pulumi Kubernetes Operator.
- [0011-opt-in-startup-plugin.md](0011-opt-in-startup-plugin.md): startup skills ship as an
  opt-in second plugin, guidance and never a gate.
- [0012-secrets-identity-first.md](0012-secrets-identity-first.md): secrets are identity first
  and rotated automatically; manual rotation is a registered exception.
- [0013-language-quality-contract.md](0013-language-quality-contract.md): a quality
  contract every language fills through a shape and a toolchain module, filled first by Rust for
  wasm components.
- [0014-wasm-app-architecture.md](0014-wasm-app-architecture.md): proposed; a wasm app is one
  component with an embedded frontend, one host seam, generated types and no state in memory.
- [0015-machine-guard.md](0015-machine-guard.md): the dispatching session checks load, memory and
  disk before each wave, a guard hook warns it, and only clean merged worktrees and the harness's
  own temp dirs are removed automatically.

Up: [docs](../index.md).
