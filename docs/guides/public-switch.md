---
type: guide
title: The public switch
description: The owner's ordered checklist for making the repo public with the agent-identity protection of plan section 14.1.
---

# The public switch

The repo goes public only after these steps, in this order. They set up the leading option of [plan section 14.1](../plan/security.md#141-open-decision-maintainer-and-agents-on-the-public-repo): the owner's account, a narrow token for agent sessions, and a server gate for foreign pull requests. The parts that are code are already in the repo: `.github/workflows/trust-gate.yml`, the `main` ruleset and the fork approval rule in `src/rulesets.ts`, and the trust checks of `loopfactory stack merge`. Every step below is an owner action in the browser or on the owner's machine; no agent does them.

## 0. Before the switch

- **Fresh history, then the first tag.** The history starts fresh in a new repo at the switch
  ([plan section 13](../plan/open-source.md)), and a tag, every pin on a commit SHA and the link
  of the GitHub Packages package stay with the old repo. Recommended order: recreate the repo with
  the fresh history first, then sign `v0.1.0` there. Consumers then pin the registry version
  (`"@nielshen/loopfactory": "0.1.0"`) and that tag, never a commit of the old repo, so nothing is
  re-pinned. The other order, tag now and re-tag `v0.1.0` in the new repo, makes every consumer
  re-pin its workflow SHA and plugin `sha` and may need the package re-linked or re-published. The
  owner decides the order before the tag is signed.
- **Blocker: the private names secret.** Set the repository secret `LOOPFACTORY_PRIVATE_NAMES`
  (one name per line) in this repo and in every consumer repo, from the file outside the repos:
  `gh secret set LOOPFACTORY_PRIVATE_NAMES --repo <owner>/<repo> < <file>`. `gh secret list` must
  name it. Until then the private-content rule in CI only prints its notice, and the scrub rests
  on the local run.
- **Until the switch, the rules are advisory.** A private repo of a free account has no rulesets
  (`GET /rulesets` answers 403, "Upgrade to GitHub Pro"), so `trust-gate` and the required `check`
  enforce nothing, here and in every private consumer repo. "Merge when `check` is green" rests on
  the local `bun run check` until step 5.

## 1. Create the agent token

In GitHub, Settings, Developer settings, Fine-grained tokens, create a token:

- **Resource owner:** your account. **Repository access:** only this repo; a product repo gets its own token.
- **Expiration:** set one (90 days at most) and renew it by hand.
- **Repository permissions:** Contents read and write, Pull requests read and write, Issues read and write, Actions read. GitHub adds Metadata read. Nothing else: no Administration, Workflows, Commit statuses, Deployments, Environments, Secrets or Variables.
- **Account permissions:** none.

## 2. Replace the broad login in agent sessions

- On the machine where agents run, log the broad `gh` login out (`gh auth logout`) and keep no admin-capable token there. Admin work happens in the browser, or in the short admin login of step 5.
- Give agent sessions the token through the environment (`GH_TOKEN`), from a file outside every repo. Never paste it into a session.
- Check it: in an agent session, `gh auth status` names the token from `GH_TOKEN` and no other login, and the token's page lists only the permissions above.

## 3. Trust no one else, or name them twice

`trust-gate` and `stack merge` trust the repo owner, by numeric user ID, never by login. To trust another person, a co-maintainer, add their ID (`gh api users/<login> --jq .id`) in one PR to two places: the JSON list in both `contains(fromJSON('[]'), ...)` calls of `.github/workflows/trust-gate.yml`, and `trustedAccounts` in `harness.config.ts`. Never add a bot.

Renovate is not trusted. Once the repo is public, every Renovate PR waits in `foreign-pr` and `stack merge` refuses it. You read it, approve it and merge it yourself.

## 4. Flip the visibility

Check that the scrub of [plan section 13](../plan/open-source.md) is done. Then, in Settings, General, Danger zone, make the repo public. Do steps 5 and 6 right after: until they are done, a fork PR can turn green, because GitHub offers required reviewers on environments and rulesets only on public repos for this plan.

## 5. Protect the gate, then apply the rules

1. **The `foreign-pr` environment.** In Settings, Environments, open `foreign-pr`. If no PR by someone else has created it yet, create it with New environment. Set:
   - **Required reviewers:** you.
   - **Allow administrators to bypass configured protection rules:** off.
   - **Deployment branches and tags:** protected branches only (the gate runs from `main`).
   - No secrets and no variables.
2. **The rulesets and fork approval.** In a shell no agent uses, log in with an admin-capable account (`gh auth login`; the agent token cannot write these rules). Run `loopfactory rulesets apply`, which must exit 0, then `loopfactory rulesets --check`, which must report "merge settings and rulesets in sync". Then log out again (`gh auth logout`). Besides the rulesets, `apply` sets Actions, Fork pull request workflows from outside collaborators to **Require approval for all outside collaborators**. With that, no workflow of a fork PR runs before you approve it. Check the setting in Settings, Actions, General.

The `main` ruleset then requires a PR with 0 approvals and green `check / check` and `trust-gate` jobs from GitHub Actions. It forbids force pushes and deletion and has no bypass actor, so your own account is bound too.

## 6. Clean up the window and verify

1. **Foreign PRs opened since step 4.** Close every PR by someone else that was opened between step 4 and the end of step 5, or rerun its `trust-gate` (Actions, the run, Re-run all jobs). A green `trust-gate` from that window would otherwise still count for its head commit.
2. **A real fork PR.** Open a test PR from a fork or a second account. Its workflows wait for your approval to run, `trust-gate` waits in `foreign-pr`, `stack merge` refuses it, and the PR cannot merge before you approve.
3. **A spoofed gate.** In that fork, add a workflow on `pull_request` with a job named `trust-gate` that only runs `echo` (and one named `check`). It must not run before you approve the fork's workflows. Do not approve it; close the PR.
4. **An own PR.** Open one: `trust-gate` is green at once.

## How to approve a foreign PR

An approval is a merge decision. Approving a fork's workflow run and approving `trust-gate` both let a holder of a write token merge that commit.

- **Before approving the fork's workflow run:** read its `.github/` diff. A fork can bring its own workflow with a job named `trust-gate` or `check / check` that is green at once. Once you approve that run, its fake green counts for the required check.
- **Before approving `trust-gate` in `foreign-pr`:** compare the head SHA of the waiting run with the commit you reviewed. A push after your review starts a new run; approve only the run of the commit you read.

## What this protects against

- **An agent merges a foreign PR.** The PR cannot merge until you approve its workflows and `trust-gate`. `loopfactory stack merge` refuses every PR whose author or head pusher is not you or a trusted user ID, whose head lives in a fork, or whose checks did not all run green.
- **The agent token changes the rules.** It cannot edit rulesets, workflows, environments or secrets, cannot approve the environment, and cannot set a commit status.
- **Fork CI steals secrets.** `trust-gate` runs from `main` with no permissions, no checkout and no secrets. `check` keeps every other `pull_request_target` use red.

## What it does not protect against

- **A spoofed check you approve.** Required checks are matched by job name and app (GitHub Actions). A fork workflow you approve can report `trust-gate` green. A GitHub App of your own that sets the gate as a commit status, with its own integration ID, would close this. It is the stronger later option; for now, read the `.github/` diff before you approve.
- **Laundering.** A writing session that still gets foreign text (a pasted comment, a dependency's README, a web page) can be talked into writing harmful code itself and merging it as own work. The defences are the session split, the reviewer agent, and you reading the diff of anything that began with foreign input.
- **An approved foreign PR.** After your approval the server no longer tells it apart from your own. An agent that calls the API directly, not `stack merge`, can merge it. Approve only what you would merge yourself.
- **Token theft.** Whoever holds the agent token can open a PR as you and merge it once CI is green. Expiry and masking the token from the agent reduce this.
- **Everything outside these controls:** data sent out through allowed hosts, foreign code run locally outside a sandbox, anything outside the sandbox (file tools, hooks, MCP servers), a compromised dependency, action or maintainer account, and plain agent mistakes.
- **Frozen acceptance files.** The code-owner review that guarded `acceptance/` is gone. `check` still names every changed frozen file, but no server rule stops an own PR that edits one.

Up: [guides](index.md).
