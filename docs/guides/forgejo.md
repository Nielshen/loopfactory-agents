---
type: guide
title: A product on Forgejo
description: What a product repo on a Forgejo server needs - the CI stub, the runner's image and secrets, the agent's token, and what stack merge asks of the repository.
---

# A product on Forgejo

For Forgejo 15. What the harness covers there and why is in the [spec](../specs/forgejo.md).

## The check in Forgejo Actions

1. Write the workflow: `loopfactory stubs --write --forgejo`. It adds
   `.forgejo/workflows/check.yml`, which installs the harness from the lockfile and runs
   `bun run check`. Forgejo ignores `.github/workflows/` once `.forgejo/workflows/` exists, so delete
   `.github/workflows/check.yml` unless the product is on GitHub too. From then on
   `loopfactory stubs --write` and the rule `stubs` keep the file as they keep GitHub's. Jobs of your
   own go between its app markers, whole and beside the job `check`. A workflow of that name written
   by hand is kept, and the command says what to do.
2. Switch Actions on for the repository, and give it a runner whose image holds:
   - `git` and Node 24, which the checkout action needs;
   - Bun at the version of `packageManager` in `package.json`. The job installs no Bun and nothing
     compares the two, so the image moves together with that line;
   - gitleaks at the version the rule `secrets` names when it is missing;
   - what the product's own languages need for their checks.
3. The job asks for a runner with the label `docker`. For another one set the variable
   `CHECK_RUNNER` of the repository or the organisation to its label.
4. Two secrets of the repository, not of the organisation, whose other repositories would get them
   too:
   - `NPM_TOKEN`: the harness's package comes from GitHub Packages, which a token of Forgejo cannot
     read. Use a GitHub token that can read packages and nothing else, with an expiry date, since the
     workflow of anyone who may write to the repository can read it.
   - `LOOPFACTORY_PRIVATE_NAMES`, only if the product has a list of private names.

   A pull request from a fork gets no secrets, so its install fails and its check is red.
   `stack merge` refuses forks anyway: bring the work in on a branch of the repository.
5. Protect `main` and require the status `check / check (pull_request)`. A pull request can still
   rewrite the workflow, the script `check` in `package.json`, or `bunfig.toml` (whose `preload`
   and `[install.security]` scanner run during `bun install` or before `check.ts`), and get that
   status in green or read `NPM_TOKEN`. The protected file patterns `.forgejo/**`, `package.json`
   and `bunfig.toml` (written `.forgejo/**;package.json;bunfig.toml`) of the branch protection stop
   these paths. They hold up every other change of these files too, each harness update included,
   until somebody lifts them for it.

**The job's token can write to the repository.** Forgejo does not know `permissions`, and only the run
of a fork gets a token that reads. The stub takes it out of the environment of the install and of the
check, and the checkout leaves none behind, so a package in a version bump does not simply find it. Code
that runs in the job can still get at it with some effort, for instance through files the runner uses
after the step. The one check that would use the token is left out, as on GitHub: whether a pull
request below the top of its stack closes an issue. `handoff --check` and `stack merge` ask that on the
agent's machine.

The job checks out with `actions/checkout`, which Forgejo fetches from the server its administrator
set for actions (by default `data.forgejo.org`, which has the pinned commit). Its version moves with the
harness, and the harness's Renovate preset leaves it alone; another updater has to as well, or the rule
`stubs` turns red.

## The agent's machine

- `FORGEJO_URL`: the server's address, the same host as the remote `origin`.
- `FORGEJO_TOKEN`: an access token with `write:repository` and `read:organization`, given through the
  environment. The harness never prints it or hands it to another program.
- Git signs in on its own: an SSH address of `origin`, or a credential helper.

`handoff`, `stack open`, `stack ready`, `stack merge`, `stack delete-branch` and `sweep` then work as on
GitHub. A pull request is a draft while its title begins with `WIP:`; `stack ready` takes that off.

## What `stack merge` asks for

- The repository is private. In an organisation's repository the authors and those who push are its
  members; in a user's own only that user's work lands. `stack merge` refuses the work of anyone else
  who may write.
- Members do not hide their activity in their profile, or the run cannot see who pushed. No deploy key
  has write access: it pushes in the name of the repository's owner.
- No member's token is kept as a secret of the repository: any writer's workflow could then act as that
  member.
- Checks run in Forgejo Actions. A status that somebody posts over the API does not count unless a
  trusted account posted it.
- A workflow of your own that runs on `push` and `pull_request` has `${{ github.event_name }}` in the
  name of its concurrency group, or the one run cancels the other and the pull request stays red.

## Only on GitHub

`new-app --github`, `placement`, `rulesets`, `release`, `metrics`, `lessons`, `issues sync` and
`review-external` use `gh`. Create the repository on Forgejo by hand, and protect its branch there.

Up: [guides](index.md).
