# Contributing

loopfactory is built in small pull requests, one per build step of the
[plan](docs/plan/index.md). The owner reviews and merges every pull request.

## Setup

1. Install [Bun](https://bun.sh) at the version in `package.json` (`packageManager`).
2. `bun install`
3. Install [gitleaks](https://github.com/gitleaks/gitleaks) at the version pinned in
   `src/check/secrets.ts` (`GITLEAKS_VERSION`): download the release archive for your platform,
   compare its SHA-256 with the release's `checksums.txt`, and put the binary on your `PATH` (or
   point `GITLEAKS_BIN` at it). `check` fails on any other version.
4. Turn on the one local hook, the secret scan of staged changes:
   `git config core.hooksPath .githooks`
5. Only for `loopfactory review-external`: a container runtime for the sandbox, on macOS Apple's
   [`container`](https://github.com/apple/container) (`container system start`), on Linux `docker`
   or `podman` ([ADR 0009](docs/decisions/0009-vm-sandbox-for-foreign-code.md)). Its sandbox test
   is skipped without one.

## The check

`bun run check` runs every rule (branch, PR title, workflows, private content, secrets, frozen
files, docs, unused code) and then lint, format, type check and tests. CI runs the same command.
`bun run fix` formats and applies lint fixes first.

The private-content rule also reads a list of private names from a file outside the repo
(`~/.config/loopfactory/private-names.txt` or `LOOPFACTORY_PRIVATE_NAMES_FILE`, one name per
line). CI reads it from a repository secret. Never commit the list.

A legitimate match of the path, e-mail or IP patterns is allowed per file in
`private-allowlist.json`, a list of `{ "path", "pattern", "reason" }` entries; `path` is a file or
a glob (one entry for a generated tree), `pattern` is the
found text as a masked literal (every `.` and `/` escaped with a backslash, no wildcard). Keep it
minimal: an entry that allows nothing is red. It never allows a private name or a secret.

## Pull requests

- Branch names start with a Conventional Commit type: `feat/<issue>-<slug>`, `fix/…`.
- The pull request title is a Conventional Commit header; squash merges put only the title on
  `main`.
- A change to a skill or agent brings its eval case with a red and a green record, or the
  maintainer records them (docs/plan/evals.md, section 9).
- Say so in the description when an agent wrote the pull request.
