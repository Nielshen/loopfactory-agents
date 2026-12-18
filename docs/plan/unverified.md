---
type: plan
title: "Unverified"
---

# 20. Unverified

Nothing was installed or run for this plan. Each point names the step that settles it.

**Evals ([step 3](build/step-03-evals.md) spike).**

- Settled by the [eval runner spike](../spikes/evals.md) on 2026-12-02: the five spike points of [9.6](evals.md#96-runner-and-case-format),
  the promptfoo config keys, matching `run_in_background`, the headless completion notification,
  and whether the first case goes red on the current model (its record is in
  `evals/history.jsonl`).
- That promptfoo stays MIT and maintained under its new owner.
- Tokens per run, and so the real cost of a release or new-model run: about 30,000 to 100,000
  tokens and 0.12 to 0.19 USD list price per run on the pinned model (spike), undercounted by
  promptfoo for runs that wait for a background task.
- `claude plugin eval` is early access; whether the scenarios fit its limits matters only for the
  fallback.

**Usage and removal (steps [4](build/step-04-usage.md) and [12](build/step-12-metrics-selfcheck.md)).**

- How long transcripts are kept. (The shape of the lines for skill, agent, slash-command and MCP
  calls was checked in [step 4](build/step-04-usage.md) and is described in `src/usage/transcript.ts`.)
- That 30 days and "sessions on 10 of them" are the right window.
- How fully transcripts carry token usage for subagents.
- That the static count of `loopfactory context` (characters of descriptions, listings and
  `AGENTS.md`) tracks what an empty session really costs in input tokens, and that 3 characters
  per token is a fair estimate for Claude's tokenizer. [Step 5b](build/step-05b-context-budget.md)
  was built without a model run or an API key, so the live comparison (the input tokens of an
  empty headless session with and without the plugin, or `count_tokens`) is still open; the
  budget is in characters, so the ratio changes only the printed estimate.
- That Claude Code's prompt audit can be called from inside a skill; if not, the self-check asks
  the owner to run it and reads the result.

**Docs ([step 2a](build/step-02a-check.md)).**

- That remark and `unified-engine` run under Bun; that `remark-validate-links` also checks links
  to files outside the linted set; that the editor extension loads a local plugin.
- How many existing docs of the first two apps fail the two house rules.

**Coding standards (steps [2a](build/step-02a-check.md) and [2b](build/step-02b-lint-rules.md)).**

- The Oxlint facts are from its docs and rule list; the speed figures are the project's own.
- That the type-aware strict set in Oxlint matches the typescript-eslint strict preset rule for
  rule; the exact shape of `oxlint.config.ts` (the helpers are a sketch); JSON output good enough
  to build the baseline from; that Oxlint has no suppression file.
- Oxlint's JS plugins are alpha: whether the own rules run there, and at what speed cost. If the
  ESLint fallback is needed, it still needs a parser, and whether that parser works with
  TypeScript 7 alone is open.
- Whether oxfmt's import sorting can put project-internal imports last, and its Markdown output
  beside the docs linter.
- Which test-plugin rules apply to `bun:test`.
- How noisy `no-null`, `ban-switch`, the strict type rules and the stricter compiler flags are on
  existing code; whether `import/no-cycle` is cheap enough to stay on.
- Whether knip's finding for unlisted dependencies makes the own rule `declared-dependencies`
  redundant.
- That `check` can compare effective configs well enough to detect a loosening; the first version
  may detect only "off" and "removed from files".

**Inheritance (steps [1](build/step-01-skeleton.md) and [7](build/step-07-setup-placement.md)).**

- That a called reusable workflow runs against the caller's repository and token; secrets are
  passed by name. That a reusable workflow in a **private** harness repo can be called from other
  private repos of the same owner before the public switch.
- Renovate: the combination of repo preset, path and tag pin, and tokenless access to a public
  preset; its default grouping of one dependency across several package files in one repo.
- That one git tag can be the plugin pin, the package pin, the workflow ref and the preset pin,
  and that the tools resolve as dependencies of the harness package under Bun; that `bunx` from a
  git tag is fast enough for `check`.
- Whether Bun installs a tag-pinned git dependency from a private repo in CI without extra setup.
- Why the [step 1](build/step-01-skeleton.md) PR got no workflow run at all (2026-12-02: no run, no check suite, no registered
  workflow after `opened` and `synchronize`, PR mergeable, Actions enabled; the repo has no
  workflow on its default branch yet). Until a run exists, the stacked step PRs run `bun run check`
  locally, and the required check name `check / check` (caller job `check`, called job `check`)
  is unverified. Settled by the first run after the workflows reach `main`.

**Placement ([step 7](build/step-07-setup-placement.md)).**

- `bun install` wall time per worktree, alone and with a merged lockfile.
- The effort of a history split with scrub, which the visibility cost line states only in words.

**Platform and deploy (steps [16](build/step-16-deploy-checks.md) to [21](build/step-21-capabilities.md)).**

- Footprint of the GitOps engine, the infra operator and Kyverno on a small cluster: no measured
  figure was found.
  Measured on the first cluster before steps [18](build/step-18-security-rules.md) and [21](build/step-21-capabilities.md).
- That the bound infra operator supports a user's hoster. Where it does not, outside resources
  cannot be its resources; whether they then stay in the user's Pulumi program,
  which the "minimal bootstrap" rule excludes, is open for the owner ([step 21](build/step-21-capabilities.md)).
- With Crossplane as the infra operator: its namespaced Managed Resources were complete for some
  provider families only ([step 21](build/step-21-capabilities.md)).
- The Kyverno CLI with the current policy type; one policy file covering a Deployment in CI and a
  Pod at admission (generated admission policies and rules for pod controllers exclude each
  other); the stability and removal dates of Kyverno's policy types; its defaults for namespace
  exclusions and webhook failure; typed imports of its CRDs with `cdk8s import`. All in the spike
  of [step 18](build/step-18-security-rules.md), which also decides whether the API server or Kyverno's webhook enforces the simple
  validations.
- A kustomize pin directory that references rendered files outside its own path under the GitOps engine,
  and the dependency bot bumping tag and digest in one entry ([step 19](build/step-19-service-shape.md)). The pin file is the one
  YAML file not rendered from TypeScript; if the spike fails, the pin moves into TypeScript at the
  price of a re-render per bump.
- Overriding a route's host per preview; the delay of a hosted dependency bot for image tags
  ([step 19](build/step-19-service-shape.md)).
- That CI's pinned kustomize builds what the GitOps engine's bundled one builds ([step 19](build/step-19-service-shape.md)), and that the
  Kyverno CLI can test a rule that depends on the requesting service account ([step 18](build/step-18-security-rules.md)).
- That the `Bootstrap` component installs unchanged on any conformant cluster, and what a
  distribution needs before it ([step 17](build/step-17-platform-shape.md)).
- How fork PR workflows and the Read role behave for private forks in a free organization, and
  which plans allow rulesets on a private platform repo ([step 20](build/step-20-foreign-contributors.md)).
- Whether a store that is usable from every namespace can be limited to some, for a platform that
  starts with one cluster-wide secret store ([step 17](build/step-17-platform-shape.md)).
- That Bun installs a tag-pinned git dependency for the constructs, and for a private profile
  package over HTTPS with a token ([step 17](build/step-17-platform-shape.md)).

**Toolchains and Rust ([step 22](build/step-22-toolchains.md), proposed).** The tool facts of
[ADR 0013](../decisions/0013-language-quality-contract.md) were read from docs and releases on
2026-12-18; the open points are listed in the [Rust guide](../guides/rust.md#unverified).

**Release ([step 14](build/step-14-domain-skills.md)).** Built without a real tag or release run.

- Artifact attestations need a public repo or GitHub Enterprise Cloud (the action's README, read
  2026-12-11). Settled 2026-12-12: the attest step runs only when `github.event.repository.private`
  is false and leaves a notice otherwise. Unverified: that the field is set the same way when a
  product calls the workflow through `workflow_call`.
- The package on GitHub Packages (owner decision 2026-12-12), built without a real publish: that
  `bun publish` with `NPM_CONFIG_REGISTRY` and `NPM_CONFIG_TOKEN` set to the job's
  `GITHUB_TOKEN` publishes `@nielshen/loopfactory` and links it to the repo; that a consumer's own
  `GITHUB_TOKEN` with `packages: read` installs it once the package's **Manage Actions access**
  lists that repo (GitHub's docs say so for packages with granular permissions, user-owned ones
  included); that Bun expands `$NPM_TOKEN` in `bunfig.toml` (Bun's docs say so); and that a
  caller job's `packages: read` reaches the reusable check's install.
- That GitHub's tag API reports `verification.verified` for an SSH- or GPG-signed annotated tag
  whose key is on the tagger's account, and that the job's read-only token may read it.
- That `./.github/workflows/check.yml`, called from the release workflow, resolves to the harness
  file when a product calls the release workflow; and that a product, whose manifest and suite
  differ, can use the workflow at all (it needs `.claude-plugin/plugin.json` and eval cases).
- The tag ruleset (only the owner creates `v*` tags; none is moved or deleted) is deferred with
  the other rulesets.

**Security and workspace (steps [1](build/step-01-skeleton.md) and [2a](build/step-02a-check.md)).**

- The exact ruleset options (code-owner review with no bypass for a solo owner, tag rules); which
  plans allow rulesets on private repos; that a machine account fits GitHub's terms for this use.
  Seen on 2026-12-02: the private repo on the free plan answers every ruleset and branch-protection
  call with 403 "Upgrade to GitHub Pro or make this repository public", so [step 1](build/step-01-skeleton.md) reports the
  deferral.
- Open (owner, before the public switch): maintainer and agents on the public repo, [section 14.1](security.md#141-open-decision-maintainer-and-agents-on-the-public-repo).
  For its leading option, not checked: that rulesets are free on a public repo of a personal
  account, which actors its bypass list offers, that an environment's required reviewer works
  without administrator bypass there, that `pull_request_target` still runs for fork PRs under
  GitHub's current default for public repos, that a check from a `pull_request_target` run
  counts as a required check on the PR's head commit, that a token without the deployments
  permission cannot approve an environment, and how the sandbox masks a token. Also not checked:
  that the repository activity API (`GET /repos/{owner}/{repo}/activity`) names the pusher of a
  branch head and is readable with the agent token, which `stack merge` relies on; that the fork
  approval API (`actions/permissions/fork-pr-contributor-approval`, seen on 2026-12-12 answering
  422 "not allowed for private repositories") takes `all_external_contributors` on the public
  repo; and how GitHub treats a fork's own job named `trust-gate` next to the real one (residual
  risk: the owner approves a fork run whose workflow fakes the gate, so he reads its `.github/`
  diff first; [section 14.1](security.md#141-open-decision-maintainer-and-agents-on-the-public-repo)).
- Deferred ([step 1](build/step-01-skeleton.md), 2026-12-02): `rulesets apply` exits 3, rulesets deferred to the public switch.
- Public switch: the history starts fresh in a new repo; nothing is imported with its commits
  ([open source](open-source.md)).
- Settled by the [sandbox spike](../spikes/review-external-sandbox.md) on 2026-12-02: `review-external`
  uses Apple's `container` on macOS ([ADR 0009](../decisions/0009-vm-sandbox-for-foreign-code.md)), with
  the flags listed there. Not run: the Linux path (`docker` or `podman`).
- Which plugin wins when `--plugin-dir` loads a folder whose plugin is also installed from the
  marketplace.
- How cleanly the predecessor's scripts separate from product code when moved; the sizes of steps
  [10](build/step-10-stack-handoff.md), [11](build/step-11-acceptance-review.md) and [13](build/step-13-quality-tools.md) are estimates.

Up: [plan](index.md).
