---
type: plan
title: "Placement: repo per product"
---

# 6. Placement: repo per product

**Decision** ([ADR 0004](../decisions/0004-repo-per-product-with-placement.md)): one repo per product,
not one monorepo for all apps. A product repo may be a workspace monorepo of its own.

The two main reasons:

1. **Claude Code configures per repository root.** `AGENTS.md` loads from the start directory and
   its parents; project settings in `.claude/settings.json` are not inherited from parent
   directories, and a task worktree reads the settings of the repository root. So everything in one
   repo shares one root `AGENTS.md`, one plugin pin, one permission set, one MCP list and one skill
   tree. Unrelated apps in one repo would share all of that, and skill descriptions accumulate
   until some are cut.
2. **Worktree size on a CPU-bound laptop.** Every task worktree checks out the whole repo and
   installs its whole lockfile. With many parallel worktrees that cost multiplies. Sparse checkouts
   would help but rest on a git feature its manual still calls experimental.

Further reasons: rulesets and required checks are per repository, and a workflow skipped by a
`paths` filter leaves a required check pending, so per-app required checks are not possible in one
repo; each product keeps its own tags, release rhythm, issue board and blast radius; standard CI
runners are free only for public repos.

The benefits of a monorepo that matter (shared lint and config packages, atomic changes, one
install) exist inside each product, and [section 5](inheritance.md) supplies the shared configs across products.

## 6.1 The rule

A new app gets **its own repo** by default. It goes **into an existing repo** only when both hard
gates pass and at least one strong reason holds.

Hard gates (a failure means own repo):

1. **Data and secrets boundary.** The new app may see everything the host's sessions, CI and
   collaborators see, and the reverse. A repo that holds private data is never a host, and private
   data never shares a repo with code that may go public.
2. **The stack fits the host's install.** It can live in the host's workspace install without a
   second toolchain at the root.

Strong reasons (one is enough once the gates pass):

- **Shared source that changes together.** It imports the host's unpublished workspace packages,
  or host and new app must change in the same PR (wire format, shared types, content).
- **Same product.** Same users and domain, released or deployed as one thing (a server, an admin
  page or a companion client of an existing app).

Costs to weigh, shown in the table but never a gate:

- **Visibility.** A project can later be extracted from its host (a history split of its path) and
  made public. The cost is the extraction and the scrub of that path's history. A new app that is
  meant to become public while the host stays private carries that cost from the first commit, so
  the table states it and the owner decides.
- **Release rhythm.** A project that deploys on its own needs a tag prefix and its own release
  stub.
- **Worktree size.** What the project adds to every worktree of the host.

Not reasons: the same stack, the same owner, the same shape, reuse of lint or TypeScript config
(the harness provides it), or reuse of a generic helper.

**Where shared code goes: three tiers.**

1. **A best practice for apps in general goes into the harness**: a config, a check, a skill, a
   generic helper in the harness package. Every product inherits it at the pinned tag.
2. **Code that is truly specific to one app stays in that app's product repo.** One repo per
   product, never a monorepo across products.
3. **The few things that two repos share and that are not general practice go into their own small
   package repo**, pinned by tag in both.

Tier 3 follows the rule of the second consumer: with one consumer the code stays where it is, and
no shared-library repo is created before two real consumers exist.

## 6.2 The placement step

Before anything is created, `new-app` evaluates the new app against the repos that exist. Facts are
gathered by code, the recommendation comes from the rule, and the owner confirms.

**About the new app**, asked in one round or given as flags: name, one sentence on what it is and
for whom, shape, intended visibility now and later, how it is released, which existing code it
expects to import, and which data or secrets it touches.

**About each existing repo**, gathered by `loopfactory placement --facts` (pure code, no model
call):

| Fact | Read from |
|---|---|
| Candidate list | The owner's repos that carry a `harness.config.ts`: local siblings, plus `gh repo list` for ones not cloned. Others are listed as "not managed" and are never hosts |
| Visibility | `gh repo view --json visibility` |
| Domain, users, data boundary | The `product` block in `harness.config.ts`: `{ summary, domain, dataBoundary, neverHost? }`, written once by `setup` |
| Projects and shapes | `projects` in `harness.config.ts` |
| Workspace packages and their exports | The root `package.json` workspaces and each package's `name`, `private` and `exports` |
| Release rhythm | The release stubs present, plus the tags of the last 90 days |
| Size per worktree | Tracked file count and lockfile package count |

The owner's repos may be private, so the facts stay on the machine: printed, and written to a file
outside any repo.

**The rule, as code.** For each candidate host, in this order, stopping at the first failure:

1. `neverHost` or not managed: excluded.
2. Data boundary differs: excluded, reason "data boundary".
3. Shape not installable in the host's workspace: excluded, reason "stack".
4. Strong reason present? The named imports resolve to the host's unpublished workspace packages
   ("shared source", computed), or domain and release match the host's `product` block ("same
   product", the one judgement, made by the skill from the two summaries and stated as such).
5. Costs are computed and printed: visibility difference, own release rhythm, added worktree size.

Result: the host with a strong reason, if exactly one remains; if several, the one whose packages
are imported; if none, own repo. Wanted code from a repo the app cannot join is reported
separately, by tier: "move to the harness" or "extract a package repo".

**Output.** One table, then one question:

```
Placement for "shop-status" (bun-web, public later, web deploy)

Repo        Data      Stack  Shared source          Same product  Costs                      Result
shop        ok        ok     @shop/wire, @shop/api  yes           private host: extract and  HOST
                                                                  scrub before going public
notes-app   personal  -      -                      -             -                          excluded: data boundary
notes-data  never a host                                                                     excluded

Recommendation: into shop as apps/status
Reason: imports two unpublished packages and ships with the shop server
Alternative: own repo; cost: @shop/wire must become a pinned package first
Proceed with: /loopfactory:new-app shop-status bun-web --into shop   [confirm / own repo / stop]
```

The decision is recorded as an ADR in the new repo or in the host. Nothing is created (no folder,
no branch, no GitHub repo) before the owner answers; `--into` or `--own-repo` given up front skips
the question but still prints the table and writes the record.

## 6.3 `new-app --into <repo>`

- Runs in a task worktree of the host on a feature branch and ends in a draft PR. It never commits
  to `main` and creates no GitHub repo, ruleset or pin.
- Writes only project pieces into the host's workspace layout, and adds the project to
  `harness.config.ts`, the workspaces list (and `playwright-core`, when the host lacks it) and
  `CODEOWNERS`.
- Refuses when a gate fails, unless the owner passes `--override <reason>`, which is recorded in
  the ADR.
- Adds no workflow: the host's one `check` job stays the only required check and covers the new
  project through `check --changed`.
- Adds a release stub with a tag prefix (`<app>-v*`) only if the project deploys on its own.

**Extracting later.** `loopfactory placement extract <project>` (later, [section 19](later.md)) splits the
path's history into a new repo, runs the private-content check over that history and lists what
must be scrubbed before the new repo may become public.

Up: [plan](index.md).
