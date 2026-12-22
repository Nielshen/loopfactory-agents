---
type: plan
title: "Inheritance"
---

# 5. Inheritance

A new product should hold facts about itself and almost nothing else. Every shared piece is
referenced from the harness at the pinned tag, and the product keeps a thin stub. Where a platform
offers no way to reference, the file is generated and `check` compares it with what the pinned tag
would generate, so a copy cannot drift unseen.

| Piece | Mechanism | Level | What the product keeps |
|---|---|---|---|
| Skills, agents, commands | The plugin, pinned by tag in `.claude/settings.json` | repo | Its own skills in `.agents/skills/` |
| CLI and every `check` rule | The package `@nielshen/loopfactory` from GitHub Packages at the release's exact version, as a dev dependency ([install guide](../guides/install.md)) | repo | One script: `"check": "loopfactory check"`; `bunfig.toml` (generated) maps the scope to the registry |
| CI | A reusable workflow: `uses: <owner>/loopfactory-agents/.github/workflows/check.yml@<sha>` | repo | About ten lines: triggers, `permissions: contents: read` (the job also `packages: read`, for the install), the `uses:` line pinned to the tag's commit SHA, inputs (Bun version, browser or emulator) |
| Release, acceptance on demand, issue sync | Further reusable workflows | repo or project | One stub each, only if used |
| Dependency updates | A Renovate preset: `"extends": ["github><owner>/loopfactory-agents#vX.Y.Z"]` | repo | `renovate.json` with the `extends` line and its own package rules |
| Lint, format, TypeScript, docs and knip configs | Package exports ([section 4.2](coding-standards.md#42-the-exports)) | repo base, project `tsconfig.json` | Files of a few lines each |
| Secret-scan config | `check` passes the harness's `.gitleaks.toml` to gitleaks | repo | An allowlist file, only if needed |
| `harness.config.ts` | `defineConfig({ product, projects: [project('client', shape('bun-web'))] })` | repo, one entry per project | Only what differs: suites, extra stages |
| Rulesets, labels, merge settings | `loopfactory rulesets apply` writes them through the GitHub API; `rulesets --check` reports drift | repo | Nothing in the repo |
| `CODEOWNERS`, PR and issue templates | Generated; `check` compares each with the pinned tag's version outside a marked product block | repo, one `CODEOWNERS` line per project | The files, with a product block |
| Pre-commit secret scan | A three-line hook that calls `loopfactory check --staged-secrets`, installed by `setup` | repo | Nothing to maintain |
| Acceptance runner | `loopfactory acceptance`: runner, freeze rule, video and clip handling, one adapter per target (`web` first, `android` later) | project | Its suites, the adapter choice, its debug hook |
| Review and taste app | `loopfactory review` | project | Its capture views |
| `AGENTS.md` | Not inherited: it holds the product's facts. The shape gives the first version; `setup` fills it | repo, optional per project | The whole file |

**Shapes are compositions.** There is one repo base (the repo-level pieces above) and one
composition per kind of project:

| Shape | CI input | TypeScript base | Acceptance adapter | Extra pieces | When |
|---|---|---|---|---|---|
| `bun-web` | Bun, browser | bundler, DOM | `web` | none | [step 7](build/step-07-setup-placement.md) |
| `rust-wasm` | Bun for the harness, `rust-toolchain.toml` | none | none yet; a smoke test under `wash dev` in the product | the Cargo configs and the mirror's `.cargo/config.toml`; toolchain module `cargo` ([ADR 0013](../decisions/0013-language-quality-contract.md)) | [step 22](build/step-22-toolchains.md) |
| `rust-native` | Bun for the harness, `rust-toolchain.toml` | none | none yet | the Cargo configs and the mirror's `.cargo/config.toml`; toolchain module `rust-native` in `cargo.ts` ([guide](../guides/rust.md#the-shape-rust-native)) | after [step 22](build/step-22-toolchains.md) |
| `expo-android` | Bun, emulator | Expo | `android` | two domain skills as recommended | later |
| `service` | Bun, container build | server | none, or `web` against an API | an image workflow, the line that names its platform, and its registration in a platform repo ([section 16](platform.md)) | later |
| `platform` | Bun, manifest render | node | none | a repo shape of its own: the config repo of [section 16](platform.md), with its Pulumi bootstrap, constructs and policies | later |

**The goal, as a test.** `/loopfactory:new-app <app> bun-web` yields, in one command and before any
hand edit: a repo whose `check` is green; a CI stub whose first run is green; rulesets, labels and
`CODEOWNERS` applied (after the one question before the GitHub repo is created); Renovate extending
the preset; `docs/` with a valid index; and a first acceptance skeleton, namely
`docs/specs/first.md` with one sentence ("The app starts and shows its name") and
`acceptance/first.spec.ts` that passes against the shape's starter page. With `--into <repo>`, on a
fixture host, it yields a green `check`, changes no repo-level file other than
`harness.config.ts`, the workspaces list (and `playwright-core`, when the host lacks it) and
`CODEOWNERS`, and a diff that touches only the new
project runs only its tests. The fixture test of [step 7](build/step-07-setup-placement.md) asserts exactly this, and it counts the
lines the product owns outside `AGENTS.md` and its source.

**A harness bump** is one PR per product: move the release (package version, plugin pin,
workflow SHA, preset tag; `check` verifies they are the same version), run `loopfactory stubs --write` to
regenerate the generated files, and fix or record new lint findings.

**Before the first tag** a product pins one full commit SHA instead, the same in all four places
(the package as `"@nielshen/loopfactory": "github:<owner>/loopfactory-agents#<sha>"`, the plugin pin in
the marketplace's `sha`, the workflow pin without its tag comment, as
`stubs --write --sha <sha>` renders it for a product whose package pin is a commit), and the
commit `bun.lock` installed. `check` passes it with a notice that a release is preferred, and is
red when releases and commits are mixed, the commits differ, or the package pins a git tag (a
release comes from the registry).

Up: [plan](index.md).
