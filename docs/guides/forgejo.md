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
   `loopfactory stubs --write` and the rule `stubs` keep the file as they keep GitHub's.
2. Switch Actions on for the repository, and give it a runner whose image holds:
   - `git` and Node, which the checkout action needs;
   - Bun at the version of `packageManager` in `package.json`;
   - gitleaks at the version the rule `secrets` names when it is missing;
   - what the product's own languages need for their checks.
3. The job asks for a runner with the label `docker`. For another one set the variable
   `CHECK_RUNNER` of the repository or the organisation to its label.
4. Two secrets of the repository or the organisation:
   - `NPM_TOKEN`: the harness's package comes from GitHub Packages, which a token of Forgejo cannot
     read. Use a GitHub token that can read packages and nothing else, since the workflow of anyone who
     may write to the repository can read it.
   - `LOOPFACTORY_PRIVATE_NAMES`, only if the product has a list of private names.
5. Protect `main` and require the status `check / check (pull_request)`.

The job checks out with `actions/checkout`, which Forgejo fetches from the server its administrator
set for actions (by default `data.forgejo.org`, which has the pinned commit).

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
