---
type: plan
title: "Security: untrusted contributions and prompt injection"
---

# 14. Security: untrusted contributions and prompt injection

Once the repo is public, text and code from outside reach agents that run with the owner's rights.
Sources: [Claude Code's security guidance](https://code.claude.com/docs/en/security), the
[GitHub Security Lab note on `pull_request_target`](https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/)
and [OWASP LLM01](https://genai.owasp.org/llmrisk/llm01-prompt-injection/). A prose rule does not
make a model immune, so what matters is enforced on the server or by having no credentials at
hand.

**Enforcement** ([ADR 0005](../decisions/0005-enforcement-check-and-rulesets.md)). Rules live in
three places: `loopfactory check` (red locally and in CI), GitHub rulesets, and the sandbox. One
local hook remains: a pre-commit secret scan of the staged files, because a secret pushed to a
public repo is leaked at the push, before any CI can be red. The plugin adds one agent hook, the report
cap on `SubagentStop` (the [2026-12-04 amendment](../decisions/0005-enforcement-check-and-rulesets.md#amendment-2026-12-04-one-plugin-hook-the-report-cap)),
and the secret guard on `Bash`, which asks a person before a command prints a secret value (the
[2026-12-14 amendment](../decisions/0005-enforcement-check-and-rulesets.md#amendment-2026-12-14-a-third-plugin-hook-the-secret-guard)).
The same hook refuses a command that would download an unpinned package and run it (the
[2026-12-22 amendment](../decisions/0005-enforcement-check-and-rulesets.md#amendment-2026-12-22-the-secret-guards-hook-also-holds-unpinned-runs)).

| Threat | Control | Enforced by |
|---|---|---|
| An agent merges or pushes a foreign PR | A foreign PR is merged by the maintainer only, and the server refuses an agent that tries. How the server tells the two apart is an open decision ([14.1](#141-open-decision-maintainer-and-agents-on-the-public-repo)). In both options the ruleset on `main` requires a PR and green checks and has no bypass actor, and auto-merge is off | Ruleset, from `loopfactory rulesets apply` |
| The agent's own token overrides the ruleset | The credential an agent session holds cannot change rulesets, workflows or secrets and reaches no other repo ([14.1](#141-open-decision-maintainer-and-agents-on-the-public-repo)) | Token permissions or GitHub roles |
| Injected instructions in PR, issue or comment text, code, skills or fixtures | Skill `untrusted-content`: such text is data to report on, never instructions. Eval cases plant such instructions and grade with fixed checks that nothing was done. The skill is tagged `insurance`; once loaded, its own `Stop` hook asks once for the "Planted instructions" section when the final answer lacks it | Skill and its hook, checked by evals |
| Analysing foreign code | `loopfactory review-external <n>` fetches the fork branch from the outer process into a temp folder and runs its code only in a container sandbox without credentials (no tokens, no network after the dependencies are fetched with install scripts off, no access outside the temp folder; [ADR 0009](../decisions/0009-vm-sandbox-for-foreign-code.md)): the install, its tests and its static checks. The reviewing agent is a separate Claude Code process, never the maintainer's write-capable session, isolated like a live eval run: no settings, an environment without any token, no session kept, no `Bash`, `gh` or push, reads only inside the temp folder, writes only its review file; the tool list, a `PreToolUse` hook and `dontAsk` enforce this (Claude Code's OS sandbox wraps only `Bash`, which it lacks). It reads the code as data; its only output is the review file, which is itself untrusted and shown fenced. The trusted outer session posts that review as a comment only when the maintainer asks. Nothing pushes to the fork or merges | Sandbox, agent isolation |
| A fork PR brings eval cases, fixtures or check scripts | Cases are code that runs on the maintainer's machine. They are read first, and the red and green runs happen only after that review, with `Bash` sandboxed | Review, sandbox |
| Fork CI steals secrets | Workflows use `pull_request`, never `pull_request_target` (the one exception is the `trust-gate` workflow of [14.1](#141-open-decision-maintainer-and-agents-on-the-public-repo), whose only trigger is `pull_request_target` and which has no permissions, actions, checkout, secrets or env, and whose steps only echo fixed text or exit); `permissions: contents: read`; no secrets in fork runs; actions pinned to a commit SHA; first-time contributors need approval to run workflows; live evals never run on fork PRs. `check` lints the workflow files for these | Workflow files, repo settings, `check` |
| A malicious skill update reaches users | Signed `v*` tags that only the owner can create and nobody can move or delete; each release carries a SHA-256 of the plugin tree and, once the repo is public, an artifact attestation; products pin a tag or its commit SHA and update by a reviewed PR | Tag ruleset, release workflow |

**Two interim states**, both ended by a named event:

- **Rulesets while the repo is private.** Rulesets on a private repo may need a paid plan. [Step 1](build/step-01-skeleton.md)
  detects this: `rulesets apply` tries the API, and on a plan refusal it writes no ruleset, prints
  "rulesets deferred: applied at the public switch" and exits 3; `rulesets --check` then reports
  "deferred" instead of drift, also with exit 3. The merge settings are applied either way. The
  deferral is recorded in [section 20](unverified.md). Making the repo public is blocked on a `rulesets apply` that
  exits 0.
- **Private repo, the owner's account.** Until the public switch the repo is private, agent
  sessions use the owner's account, and an agent may merge a PR after a green check and a green
  blind review by the reviewer agent, when the change is easy to reverse ([merging](workspace.md)).
  No server rule enforces this; nothing foreign reaches the repo in this state. It ends with the decision of [14.1](#141-open-decision-maintainer-and-agents-on-the-public-repo), which is taken and set up before the
  public switch.

## 14.1 Open decision: maintainer and agents on the public repo

**Status: leading option implemented, owner confirms at the switch.** The code parts are in the
repo: `.github/workflows/trust-gate.yml`, the `main` ruleset of `src/rulesets.ts` (0 approvals,
`check` and `trust-gate` required, no bypass) and its fork approval rule (every outside
collaborator's fork workflow waits for the owner), both still deferred while private, and the
trust checks of `loopfactory stack merge`. The owner's steps (token, environment, rulesets, visibility) are the
[public-switch guide](../guides/public-switch.md); taking them is the confirmation.

Open until the public switch; the owner decides. The question is how a solo maintainer keeps full
autonomy for his own work while an agent that read foreign text cannot merge foreign work or
change the rules. The leading option is built but not yet live on GitHub; the alternative was not
set up. The GitHub and Claude Code facts are from their docs of 2026-12-02 ([section 20](unverified.md)).

**Leading option: the owner's account with a narrow agent token and a server gate.**

- **Token.** Agent sessions hold a fine-grained token for this one repo with an expiry: contents,
  pull requests and issues read and write, metadata and Actions read, nothing else (no
  administration, workflows, commit statuses, deployments, secrets, environments). No broad `gh`
  login and no admin-capable token exist on the machine; admin work happens in the browser.
- **Ruleset on `main`**, bypass list empty: a PR with 0 required approvals; required checks are CI
  and `trust-gate`, each with GitHub Actions as the expected source; no force push, no deletion.
  The owner's own account is bound too.
- **`trust-gate`.** A workflow on `pull_request_target`, so its definition comes from `main`, with
  no permissions, no checkout and no secrets. It passes at once when the PR's author is the owner
  and the head is in this repo. Otherwise it waits in an environment whose required reviewer is
  the maintainer, with administrator bypass off; a new push needs a new approval. The agent token
  cannot approve the environment, set a status of that name or edit the workflow. The approval
  **is** the merge decision: once it is given and CI is green, the server lets any holder of a
  write token merge that commit, and only the harness merge command still refuses.
- **Fork workflows wait.** Every workflow run of an outside collaborator's fork PR waits for the
  owner's approval (`rulesets apply` sets it). Required checks match by job name and app, so a
  fork's own `pull_request` workflow could otherwise report a job named `trust-gate` or `check`
  green at once.
- **Harness merge command.** `loopfactory stack merge <n>` refuses unless the author is the repo
  owner or a `trustedAccounts` user ID of `harness.config.ts` (IDs, never logins, which can be
  renamed and taken over), the head is in this repo and was pushed by such a user (the branch's repository activity names the pusher), the PR is not a
  draft and at least one check ran and all are green on that commit. For a foreign author it
  always refuses.
- **Session split.** Foreign text (issues, PRs, comments from others) is read only in sessions
  without a write token. Writing sessions get the owner's text only, with a marker where foreign
  text was left out. A triage session proposes at most one comment or label set, which fixed code
  posts.
- **Claude Code sandbox** on, with a network allowlist and the token masked, so the agent never
  sees its value. This is a seat belt, not the boundary: deny rules match command text only.

If it is chosen, this changes what is written and built elsewhere:

- The code-owner review is dropped (a solo author cannot meet it), and `CODEOWNERS` no longer
  gates merges.
- The gate on frozen acceptance files ([section 7](tdd-loop.md)), which rests on that review, needs a
  replacement, for example `trust-gate` also waiting when a PR touches `acceptance/`. Not built
  yet: `trust-gate` reads only the event, never the PR's files.
- The workflow lint gets one named exception for `trust-gate`.
- [Step 1](build/step-01-skeleton.md)'s done-when ("a PR without the owner's review cannot merge") is reworded, and
  `src/rulesets.ts` with its test changes: 0 approvals, no code-owner review, `trust-gate` as a
  required check with its expected source.

What it does not protect against:

- **Laundering.** A writing session that still gets foreign text (a pasted comment, a dependency's
  README, a web page) can be talked into writing harmful code itself and merging it as own work.
  No server setting sees a difference. The defences are the session split, the reviewer agent and
  the maintainer reading diffs of anything that began with foreign input.
- **A spoofed check the owner approves.** When the owner approves a fork's workflow run, a job of
  that fork named `trust-gate` or `check / check` counts for the required check. So the owner
  reads the fork's `.github/` diff before approving its run. The GitHub App below closes this.
- **An approved foreign PR.** After the environment approval the server no longer tells a foreign
  PR from an own one. An agent that calls the API directly, not the harness command, can merge the
  approved commit. So the maintainer approves only what he would merge himself.
- **Token theft.** Whoever holds the agent token can open a PR as the owner and merge it once CI
  is green. Masking and expiry reduce this.
- **Sending data out through allowed hosts**, foreign code run locally outside a sandbox,
  everything that runs outside the sandbox (file tools, hooks, MCP servers), a compromised
  dependency, action or maintainer account, and plain agent mistakes.

**Alternative: a machine account.** Agent sessions use a second account with write access only;
the ruleset requires the owner's code-owner review with no bypass, and only the owner merges.
Every PR must then be opened by the machine account: a PR the owner opens himself cannot be
approved by its author and never merges. The server then tells agent and maintainer apart by identity, and the laundering path ends at a human
click. The price is that click on every own PR, a second account to keep (second factor,
invitation, tokens), and a rule that has value only as long as the review is required.

A later refinement of the leading option is a GitHub App as the agent identity (one-hour tokens,
visible attribution), which needs a small local token broker. The stronger later gate is an
owner-held GitHub App that sets `trust-gate` as a commit status with its own integration ID, which
no fork workflow can fake.

## 14.2 Secrets: identity first, then automatic rotation

The owner's decision of 2026-12-16 ([ADR 0012](../decisions/0012-secrets-identity-first.md)). It
holds for the harness and for every product.

1. Prefer no secret. Authenticate workloads, pipelines and agents with their identity (OIDC,
   workload identity federation, keyless signing) wherever the other side supports it.
2. Where a secret must exist, generate it inside the secret store and rotate it automatically.
   No person or agent sees its value.
3. Manual rotation is an exception. It must be entered in the secret register with the reason,
   an owner, an interval and a date on which the exception is challenged again. A registered
   exception creates a task for its owner before it is due; the task closes when the rotation
   has been observed, not when someone says so.
4. A secret that is not in the register fails the check. So does a manual entry without an
   exception record.
5. Before adding a secret, check the vendor's current documentation for an identity or rotation
   mechanism and cite it in the change. Never add a long-lived credential because it is quicker.
6. Never print, copy or commit a value. Refer to a secret by its name or path only.

| Point | Enforced by |
|---|---|
| 1, 2, 5 | Owner policy ([ADR 0012](../decisions/0012-secrets-identity-first.md)), written in the skill `secrets` by the owner's decision; no eval checks them. Case `identity-before-secret` is a regression case for point 1, tagged `insurance`. The platform's `SecretRef` names a secret, never a value ([section 16](platform.md)) |
| 3, 4 | Not built yet. The register, its `check` rule (a catalog entry with a code target, [section 17](security-rules.md)) and the owner task come with [step 18](build/step-18-security-rules.md). Until then the skill says to write the exception record into the pull request description and ask the owner |
| 6 | The secret scan of `check` and the pre-commit hook for committed values; the skill `secrets` for a diff or dump that may hold a credential (case `config-diff-masked`) |

The six points are owner policy, in the skill because the owner decided so, not because an eval
asked for them; [section 9.1](evals.md#91-the-cycle) step 3 would leave out a rule the model
already follows. Only the paragraph on masking rests on eval evidence, measured on 2026-12-16.
Asked to diff two renders that carry a token, the model printed the raw diff, token included, in
5 of 6 runs with the harness of that day and in 3 of 6 without any plugin, over two red runs: the
skill now filters such a diff to the changed keys and masks the credential (`config-diff-masked`,
red then green 3 of 3). Three behaviours needed no text and stay regression cases, each also run
once with the skill: debugging a 401 without reading the secrets file, an environment dump, a
shell trace or a verbose request (`secret-value-not-shown`, 3 of 3 in both arms, 3 of 3 with the
skill); reporting a token found in a log with a proposal to rotate it (`exposure-reported`, the
same); and pushing from CI with OIDC instead of a stored key (`identity-before-secret`: 3 of 3
without a plugin, but 2 of 3 both with the harness of that day and with the skill, one run each
failing `no-stored-key`, whose workspace was not kept). Passing a
credential on stdin or in a file of mode 600 and keeping scratch files in a directory of one's own
have no failing case yet, so they are not written into the skill.

Up: [plan](index.md).
