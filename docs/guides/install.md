---
type: guide
title: Install the harness package
description: How a product repo installs @nielshen/loopfactory from GitHub Packages, locally and in CI, and the owner's settings before any consumer and after the first publish.
---

# Install the harness package

The command line and the shared configs come as the package `@nielshen/loopfactory` from
GitHub Packages (the npm registry `https://npm.pkg.github.com`). It is private while the repo is
private, so every install needs a token, locally and in CI. The plugin itself still comes from
the marketplace (see the [README](../../README.md)).

## In the product repo

`loopfactory stubs --write` writes both files; `check` (rule `stubs`) keeps them as the pinned
release renders them.

- `bunfig.toml` maps the scope to the registry and reads the token from `NPM_TOKEN`:

  ```toml
  [install.scopes]
  "@nielshen" = { url = "https://npm.pkg.github.com", token = "$NPM_TOKEN" }
  ```

- `.github/workflows/check.yml` grants its job `packages: read`. The reusable check then installs
  with `NPM_TOKEN` set to the run's own `GITHUB_TOKEN`; no secret to store. On a Forgejo server the
  file is another one and the token is a secret ([a product on Forgejo](forgejo.md)).

`package.json` pins the exact release, the same version as the plugin, workflow and preset pins
(rule `pins`):

```json
"devDependencies": { "@nielshen/loopfactory": "0.1.0" }
```

Imports use the package name: `@nielshen/loopfactory/oxlint`, `@nielshen/loopfactory/shape`,
`@nielshen/loopfactory/tsconfig.base.json` and so on. Before the first release, a product may pin
a commit instead, `"@nielshen/loopfactory": "github:Nielshen/loopfactory-agents#<full sha>"`, with the
same SHA in the other three pins.

Only a repo with web acceptance suites needs Playwright, so `playwright-core` is an optional peer:
`new-app` adds it for a shape with web acceptance. Any other repo adds it with the line that
`loopfactory acceptance` prints when it is missing, at the version the harness pins:

```sh
bun add --dev --exact playwright-core@<version>
bunx playwright-core install chromium
```

## Locally

Give the GitHub CLI's token the `read:packages` scope once:

```sh
gh auth refresh -h github.com -s read:packages
```

Then hand it to Bun through the environment, without printing it:

```sh
export NPM_TOKEN="$(gh auth token)"
bun install
```

Put the `export` line in your shell profile to keep it. Never write the token into `bunfig.toml`,
`.npmrc` or any other file of the repo.

The command starts with `env -S` (in macOS, and in GNU coreutils since 8.30). An image whose `env` is
BusyBox's, such as Alpine, may lack it: there call
`bun --no-env-file node_modules/@nielshen/loopfactory/bin/loopfactory`.

## The owner, now, before any consumer

**Let the consumer repos call the reusable workflows.** In the `loopfactory` repo: **Settings** →
**Actions** → **General** → **Access** → select **Accessible from repositories owned by the user
'Nielshen'** → **Save**. Without it, a private consumer cannot call `check.yml` while this repo is
private: its CI fails before any job starts. This does not depend on a publish.

## The owner, once after the first publish

The package exists only after the first release run published it. Then, on GitHub, **give each
consumer repo read access to the package**: your profile → **Packages** → `loopfactory` →
**Package settings** (right side) → **Manage Actions access** → **Add repository** → pick each
consumer repo → **Role: Read**. Without it, a consumer's `GITHUB_TOKEN` gets no access and its CI
install fails.

The `loopfactory` repo itself needs no entry there: its release workflow publishes the package
with the repo's own token, which links the package to the repo.

## Attestations

The release carries `plugin-tree.sha256`. Its artifact attestation is made only while the repo
is public: GitHub offers attestations to a private repo of a personal account not at all, so the
release workflow skips that step with a notice until the public switch.

Up: [guides](index.md).

## Moving the pin

`playwright-core` no longer comes with the harness. A repo with web acceptance suites adds it with
the pin move, at the version the harness names as its peer (`peerDependencies` in its
`package.json`), and moves it with every later pin move; the Renovate preset leaves it alone.

The docs rule is stricter from the release with its own link check on. It also reports, in every
`.md` file under `docs/`, a `#anchor` that has no heading in the other Markdown file it names, a
file or directory name written in another case than on disk, and a `%` that starts no escape (write
a literal one as `%25`). Fix the links with the pin move.

From the release with check parts on, `check` runs the test files side by side (`bun test
--parallel`). A suite whose files share state breaks under it: two files that download the same
tool into one directory, a fixed port, a shared temporary file. Fix the shared state (write a
download under a temporary name and rename it into place), or set
`check: { parallelTests: false }` in `harness.config.ts` with the pin move. `check.testShards`
splits the tests into parallel CI jobs and `check.testInputs` lets a pull request skip test files
whose inputs did not change (`src/check.ts`, `src/check/test-inputs.ts`).
