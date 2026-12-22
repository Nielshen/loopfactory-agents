---
type: spec
title: The harness on Forgejo
status: accepted
date: 2026-12-22
---

# The harness on Forgejo

A product can live on a Forgejo server (version 15) instead of GitHub. There is no `gh` there, so
the harness covers the whole pull request loop itself. This spec says what is covered, how the two
hosts are kept apart and in which steps it is built. GitHub's behaviour does not change in any step.

The facts on Forgejo were read in its source at `v15.0.3`, its runner's source, its API description
or its v15 docs. The API client of steps 3 and 4 has run against a local Forgejo 15.0.13; Forgejo Actions
has not been tried yet, and what a real run must show is named with each step.

## What is covered

| On Forgejo | Step |
|---|---|
| `check`, every rule, in Forgejo Actions | 1, built |
| `handoff` in every mode; `pr-body` and `pr-title` locally | 3, built |
| `stack open`, `stack ready`, `stack merge`, `stack delete-branch`, `sweep`; `handoff --body` | 4, built |
| `stubs` writes `.forgejo/workflows/check.yml` | 5, built |
| the skills name `loopfactory` commands only | 5, open |

Three small commands replace what agents do with raw `gh` today, on both hosts: `stack open`
without a slug (the current branch, the body from a file), `stack ready <pr>`, and
`handoff --body [<file>]` (read or replace the whole body).

**GitHub only:** `release`, `rulesets`, `metrics`, `lessons`, `review-external` and the trust gate,
`placement`, `new-app --github`, the pull request lookup of `acceptance`. **Later, through the same
seam:** `issues sync`, the `review` sweep, reading reviews and comments.

## Step 1: `check` in Forgejo Actions (built)

- **Which host runs the job** (`src/host/ci.ts`): the runner sets every `GITHUB_*` variable again as
  `FORGEJO_*`, so `FORGEJO_ACTIONS=true` is asked before `GITHUB_ACTIONS=true`. It is not believed
  when `GITHUB_SERVER_URL` is `https://github.com`, and the CLI starts without the repo's `.env`
  file, which a pull request could use to name another host, title or secret scanner.
- **Base commit** (`baseCommit`): a pull request job checks out the pull request's head
  (`refs/pull/<n>/head`), not a merge commit, so `HEAD^1` would compare only the last commit. The
  base is the merge base with `origin/$GITHUB_BASE_REF`. That needs the full history
  (`fetch-depth: 0`). A pull request run without a base is a finding of the rule `base`, on GitHub
  too, where `fetch-depth: 2` is enough; before, the rules that compare only noted that they skipped.
  The harness's own workflow takes the full history when the server is not `https://github.com`.
- **Pull request or not:** a job checks a pull request when `GITHUB_BASE_REF` is set. The event name
  does not decide, because Forgejo names it `workflow_call` inside a called workflow. For the event
  `review_requested` Forgejo leaves the branch empty; the base is then the one with `main`.
- **Title and body** come from the event file (`GITHUB_EVENT_PATH`), whose `pull_request` has
  `title`, `body` and `head.ref` as on GitHub.
- **Drafts:** Forgejo has no draft state but the title's prefix, `WIP:` or `[WIP]` in any letter case
  (its default setting). `pr-title` takes it off in Forgejo Actions and judges the rest.
- **`workflows`** also reads `.forgejo/` and `.gitea/`: Forgejo runs the workflows of the first of
  `.forgejo/`, `.gitea/` and `.github/` that exists, subfolders included. It does not support
  `permissions`, so no such block is asked for in the first two. A subfolder of
  `.github/workflows/` is not read, as GitHub does not run it.
- **`pins`:** `.forgejo/workflows/check.yml` may run the installed harness itself and then needs no
  workflow pin; each job that calls the harness's workflow is held to the same release. The file is
  read as YAML; a call that cannot be read is a finding, and so is a file without `run check` or
  `loopfactory check` in a step. A workflow or action of the repo itself is not followed: a notice.

A real run must show that a checkout with `fetch-depth: 0` brings `origin/<target branch>`, that the
event file has the shape the tests build from Forgejo's source, and that taking `WIP:` off a title
starts a run (event type `edited`, which the workflow must name).

## Step 2: the seam (built)

`CodeHost` (`src/host/code-host.ts`) is what the verbs know of the server; `src/host/github.ts`
implements it with `gh`. Its users are `handoff`, `stack`, `sweep` and the rules `pr-body` and
`pr-title`. `src/host/gh-arguments.test.ts` pins the exact arguments of every `gh` call they make
and the words and exit code of a failure; it is green on the code before the move too.

- There is one `PullRequest` type. A caller names the fields it reads and gets only those, so the
  GitHub side asks for no more than before; another host may fetch everything. `currentTitle` and
  `openUrlOf` exist beside it only because their `gh` calls use `--jq`. The fields keep
  GitHub's names and words (`headRefOid`, `OPEN`, `CLEAN`), which the messages of the verbs print;
  another host translates into them.
- `HostError` holds the failed command and the server's answer; each verb words its own message.
- Who may be merged for (`src/stack/trust.ts`) is asked in another way on each host (step 4).

## Step 3: reading and writing descriptions (built)

`handoff`, `pr-body` and `pr-title` ask `codeHost` (`src/host/resolve.ts`), which gives them the
client of the right server; `src/host/forgejo.ts` is Forgejo's, over REST with `fetch`.

- **Host:** in CI as in step 1, with `FORGEJO_API_URL`. Locally the host of `origin`: `github.com`
  (an alias of the SSH configuration too), `*.ghe.com`, the host in `GH_HOST`, and a repo without a
  server go to `gh`; any other host is Forgejo only when `FORGEJO_URL` names the same one. Otherwise
  the call stops and says so. No server is probed. So a checkout whose `origin` is elsewhere no
  longer gets an answer of `gh` from another remote.
- **Token:** `FORGEJO_TOKEN`, sent only to the server of `origin`, and locally only over https or to
  this machine, never over plain http through a proxy. No child process gets it in its environment,
  not even a command that `slot` runs; no message shows it, and redirects are not followed. Forgejo
  repeats an unknown token in its refusal (401), so every answer is cleaned before it is shown.
- **Lists:** the API filters by state only, so a verb reads all open pull requests once. The closed
  ones are read only when no open one has the branch and a closed one counts, newest first up to the
  first match. One list takes at most 40 requests; past them the verb stops and says that the list
  is longer, or that none was found among the newest. One that Forgejo lists but cannot load is an
  error. A fork's pull request can be stacked on a branch but is never the one of a branch; of
  several open ones of a branch the newest is taken, and the verb says so.
- **Rules:** `pr-body` and `pr-title` skip when the server cannot be asked, and their notice says why.
- **Proof:** `forgejo-contract.test.ts` runs against a fake in `check`, and against a real server when
  `LOOPFACTORY_FORGEJO_TEST_URL` and two tokens (`src/host/test-forgejo.ts`) are set, so the fake
  cannot drift. Another test searches all output, and the environment of every child, for the token.
- **Difference to GitHub:** `handoff --line` finds the pull request of a merged commit only; Forgejo
  does not know a commit of an open one.

## Step 4: the loop (built)

`stack open`, `ready`, `merge`, `delete-branch` and `sweep` ask `resolveHost` for the server and use
the whole `CodeHost`.

- **Scopes of the token:** `write:repository` and `read:organization`.
- **Git signs in on its own.** `FORGEJO_TOKEN` goes to no child process, so a push needs an SSH
  address of `origin` or a credential helper; a push that fails over the login says so.
- **Trust** (`src/stack/trust.ts`), the strict form: `stack merge` lands work only in a private
  repository, only from a branch of the repository itself (no fork, no push without a branch), and
  only for an author who is a member of the owning organisation (for a repository of a user: that
  user) and, when `trustedAccounts` names anyone, is listed there too. Accounts are compared by
  Forgejo's user ID. A product that moves from GitHub has GitHub's IDs there and must replace them.
- **Who pushed** (`src/host/forgejo-activity.ts`): the author of a commit is whoever its text names,
  so the repository's activity (`GET /repos/{o}/{r}/activities/feeds`) is asked who made exactly this
  commit the head of the branch, for up to 30 seconds, since it can lag. Every pusher it names must
  pass the rule for authors; without one the run stops. A deploy key pushes in the name of the
  repository's owner: for an organisation that is refused, for a user's own repository it looks like
  that user, so give no deploy key there write access. **Limits:** the activity of a member who hides
  it is shown only to that member's token and an admin's, so with any other token the run stops. And
  only the pusher of the head counts: when a member updates a branch on top of a stranger's commit,
  that commit lands with it, as if the member had reviewed it.
- **A run again after a stop** (`src/stack/link.ts`, both hosts): once a pull request is merged and
  the next one is on `main`, only the stack lists in their bodies name the two together. So before
  the first merge or retarget the run writes the missing ones, and stops when it cannot. If a list is
  gone later, `stack merge` of the merged one still finds an open pull request on `main` that holds
  all of its commits; `stack merge` of the upper one does not see that it lacks a restack.
- **Scheduled merges:** "merge when checks succeed" survives a push, and Forgejo would then merge
  without any of this. So before a restack sets the base, right before it pushes, and right before
  the merge itself the run cancels one on that pull request
  (`DELETE /repos/{o}/{r}/pulls/{n}/merge`) and says so. It stops when the token may not. One that is
  scheduled after that, or that Forgejo is carrying out just then, is not seen.
- **Limit: tokens in the repository.** A member's token kept as a secret of the repository lets the
  workflow of anyone who may write act as that member: push, post a status, start a run. Keep none
  there; a bot of its own, outside the organisation, is no member.
- **Checks** (`src/host/forgejo-checks.ts`): every status of the head must be a success, and every
  name that the protection of the target branch requires must be among them. A pending or missing
  one, or no status at all, stops or waits; any other word is red; an answer or a pattern that cannot
  be read stops. The server refuses a missing required one itself, but knows nothing of the others.
- **Whose status counts:** anyone who may write can post one under any name, and to the server the
  newest is right. Here a success counts only from Forgejo Actions or from an account that passes the
  rule for authors, a bot included; one from anybody else is left out, or stops the run where nothing
  else speaks for its name. Of several posters of one name each has a say, by its newest status, so
  nobody takes back another one's red. Actions' statuses name no poster, and neither do those of a
  deleted account; so a success without one needs a job of that name, run and commit in the list of
  Actions' jobs that ended well. A job skipped together with the one it needs has no such entry: it
  holds nothing up, but does not count as a required check either.
- **Which run counts:** a run hangs on the commit, and anyone who may write can bring the same commit
  to a branch and a base of their own. So only these runs on the head count: of `pull_request` and
  `pull_request_target` for this pull request with the base it has now, since anyone who may write can
  set another one for a while; and of `push` to its branch. The last is on purpose: a required name
  that only a push run gives is met by the push that made the head, not by one of the same commit to
  another branch.
  A run that somebody started whose work may not land does not count, nor does any other event. Of
  one workflow file and event the newest run counts, of several files the worst, by the state of the
  run itself, so a rerun is waited for. A restack therefore sets the base before it pushes. A pull
  request that got a new base otherwise needs a push, or to be closed and opened again.
- **One concurrency group for `push` and `pull_request`** lets one run cancel the other, and the
  cancelled one stays the newest of its event: the pull request is red until that run is started
  again. Put `${{ github.event_name }}` into the name of the group.
- **GitHub** has checks on the commit too, so a green run for another pull request can meet a required
  name there; but the harness reads all check runs that GitHub lists for the head, and a red one among
  them stops. A commit status there is the newest of its name, whoever posted it. Read from the code,
  not tried.
- **Merge:** state, base, draft mark, head and checks are read and judged once more right before, on
  GitHub too, since the check of the merge result can take minutes. What changes between that and
  the merge itself is not seen, except the head: the server refuses when it moved (409). It deletes the
  branch when the repository's setting says so. A refusal after the merge itself, of the branch's
  deletion, counts as the merge it is; no answer in time leaves the state to be read again.
- **`delete-branch`** refuses while open pull requests are stacked on the branch: a plain delete
  leaves them open without a base, and they cannot be merged until they get another one. It says when
  it closes the branch's own open pull request.
- **Proof:** `forgejo-stack.test.ts` runs the whole loop on the fake and, when asked, on a real
  server: two stacked pull requests, a stale head, a missing, a pending and a red required status, the
  merge with the branch deleted and the child retargeted; and with a second user who may write but is
  no member: a forged commit, a posted success, a scheduled merge, a pull request from a fork, one of
  the same commit onto their own base, a base of their own set for the time of a member's push. A job
  of Forgejo Actions is ended there as a runner would end it. The fake answers from real bare repositories. The deploy key, the deleted account, the rerun of
  a job, two workflows of the same names and the hidden activity were tried by hand on 15.0.13.

## Step 5: the CI stub (built) and the skill text (open)

- **The stub** (`shapes/base/.forgejo/workflows/check.yml`) is one job of its own: checkout with the
  full history, `bun install --frozen-lockfile`, `bun run check`. The workflow GitHub's stub calls does
  not fit: it asks for GitHub's runner labels, reads GitHub Packages with the run's own token and
  installs gitleaks for x64. Bun and gitleaks come from the runner's image. The job's names give the
  status `check / check (pull_request)`.
- **Which stub a product has** is told by its files, not by asking a server: Forgejo's once it exists,
  GitHub's when it exists or neither does. `stubs --write --forgejo` writes Forgejo's for the first
  time; one that somebody wrote by hand is kept, with a word on what to do. A new app gets GitHub's.
- **The job's token** can write, and the runner puts it into every step. The stub's steps run without
  it (`env -u`), which the rules do not miss: `pr-body` only skips the closing words of a pull request
  below the top of its stack, as in GitHub's workflow. It is no wall against code in the job.
- **The app block** stands before the job `check`, so none of its lines can belong to that job, and the
  rule `stubs` reads both CI stubs as YAML: the job and everything outside `jobs` must be as generated.
  No other job, of the block or of another workflow file, may give a status the check's name;
  the values of a written-out matrix are filled in, and a file that runs only on a schedule or for a
  tag is left out.
- **The runner's label** is `docker`, or the variable `CHECK_RUNNER`. **A draft** is skipped; taking
  `WIP:` off the title starts the run.
- **The guide** is [a product on Forgejo](../guides/forgejo.md).
- **Proof:** `stubs.test.ts`; on a local Forgejo 15.0.13 without a runner: the server takes the file,
  fills in the label from the variable, gives the event `draft: true` while the title has `WIP:`, and
  starts a run of type `edited` when it goes. **Open:** one run on a real runner.
- **Skill text, open:** the handoff skill still names two `gh` calls, which `handoff --body` replaces on
  both hosts. A change of a skill needs a case that fails before it and passes after it
  ([evals](../plan/evals.md)). The other skills name only GitHub's own commands (`new-app --github`,
  `issues sync`) and stay. The context budget must not grow: no new skill, no text per host.

## What differs in Forgejo's API

| Topic | Forgejo 15 | Consequence |
|---|---|---|
| Deleted branch | `head.ref` becomes `refs/pull/<n>/head`, `head.label` keeps the name | the client reads `label` |
| Draft | `draft` can only be read; the title sets it | `WIP: ` is added on opening and taken off by `stack ready` |
| Lists | `GET /pulls` filters by state only | list once per run, filter in memory, read every page |
| Merge | `POST /pulls/{n}/merge` with `Do: squash` and `head_commit_id`; 409 when the head moved | the guarantee of `--match-head-commit`; the squash is `merge_commit_sha` |
| Stacks | a merge that deletes the branch retargets the pull requests on it (default); after a plain branch delete they stay open without a base | restack as today, keep the guard of `delete-branch` |
| Required checks | branch protection with status contexts, here `check / check (pull_request)`; anyone who can write can post a status | the server refuses the merge; the harness also judges who posted |
| Merge state | `mergeable` is a boolean | clean means mergeable, with at least one status and all of them green |
| Reviews | readable; no call resolves a thread | not covered |
| Commit to pull request | `GET /commits/{sha}/pull`, one answer, merged ones only | `handoff --line` works for merged work |

Up: [specs](index.md).
