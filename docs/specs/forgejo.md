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
or its v15 docs. The API client of step 3 has run against a local Forgejo 15.0.13; Forgejo Actions
has not been tried yet, and what a real run must show is named with each step.

## What is covered

| On Forgejo | Step |
|---|---|
| `check`, every rule, in Forgejo Actions | 1, built |
| `handoff` in every mode; `pr-body` and `pr-title` locally | 3, built |
| `stack open`, `stack merge`, `stack delete-branch`, `sweep` | 4 |
| `stubs` writes `.forgejo/workflows/check.yml`; the skills name `loopfactory` commands only | 5 |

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
  read as YAML; a call that cannot be read and a file that runs no check are findings.

A real run must show that a checkout with `fetch-depth: 0` brings `origin/<target branch>`, that the
event file has the shape the tests build from Forgejo's source, and that taking `WIP:` off a title
starts a run (event type `edited`, which the workflow must name). Until step 5, `stubs` still asks a
product for GitHub's CI stub.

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
- Who may be merged for (`src/stack/trust.ts`) still asks GitHub directly. Step 4 decides what takes
  its place on Forgejo.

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
  first match. A list that needs more than 40 requests is an error. Pull requests from forks are
  left out; of several open ones of a branch the newest is taken, and the verb says so.
- **Rules:** `pr-body` and `pr-title` skip when the server cannot be asked, and their notice says why.
- **Proof:** `forgejo-contract.test.ts` runs against a fake in `check`, and against a real server when
  `LOOPFACTORY_FORGEJO_TEST_URL` and `LOOPFACTORY_FORGEJO_TEST_TOKEN` are set, so the fake cannot
  drift. Another test searches all output, and the environment of every child, for the token.
- **Difference to GitHub:** `handoff --line` finds the pull request of a merged commit only; Forgejo
  does not know a commit of an open one.

## Next steps

4. **The loop on Forgejo.** Open as a draft (`WIP: `), `stack ready`, merge with the expected head,
   retarget, delete a branch, sweep. *Trust:* the organisation is the boundary. Heads from forks and
   public repositories are refused, the author's user ID is checked against `trustedAccounts` when
   that is set, and the pusher is not checked. *Proof:* the scenarios of `stack merge` on the fake;
   on a real server two stacked pull requests, a stale head and a red required status.
5. **Stub and skill text.** *Proof:* stub tests and one run on a real runner. The context budget
   must not grow: no new skill, no text per host.

## What differs in Forgejo's API

| Topic | Forgejo 15 | Consequence |
|---|---|---|
| Deleted branch | `head.ref` becomes `refs/pull/<n>/head`, `head.label` keeps the name | the client reads `label` |
| Draft | `draft` can only be read; the title sets it | `WIP: ` is added on opening and taken off by `stack ready` |
| Lists | `GET /pulls` filters by state only | list once per run, filter in memory, read every page |
| Merge | `POST /pulls/{n}/merge` with `Do: squash` and `head_commit_id`; 409 when the head moved | the guarantee of `--match-head-commit`; the squash is `merge_commit_sha` |
| Stacks | a merge that deletes the branch retargets the pull requests on it (default); a plain branch delete does not (what it leaves of them is to be tried in step 4) | restack as today, keep the guard of `delete-branch` |
| Required checks | branch protection with status contexts, here `check / check (pull_request)`; anyone who can write can post a status | the server refuses the merge; the harness reads statuses only to wait |
| Merge state | `mergeable` is a boolean | clean means mergeable, with at least one status and all of them green |
| Reviews | readable; no call resolves a thread | not covered |
| Commit to pull request | `GET /commits/{sha}/pull`, one answer, merged ones only | `handoff --line` works for merged work |

Up: [specs](index.md).
