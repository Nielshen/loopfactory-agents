---
type: guide
title: The quality contract every language fills
description: The gates every language in a loopfactory product provides, how a language is added as a shape plus a toolchain module, and the rules for pinning, loosening, offline runs and the local loop that hold for all of them.
---

# The quality contract every language fills

Accepted with [ADR 0013](../decisions/0013-language-quality-contract.md) (owner,
2026-12-18). The interface is `src/toolchains/toolchain.ts`; `check` runs the modules through
`src/toolchains/runner.ts` ([step 22](../plan/build/step-22-toolchains.md), part 1). The first
language filled in is Rust, in the [Rust guide](rust.md); TypeScript on Bun moves behind the same
interface in step 22, part 2.

## The gates

| Gate | Kind | What it proves | `check` part |
|---|---|---|---|
| `format` | required | the code is in the formatter's form | `format` |
| `lint` | required | no linter finding at the repo's [lint level](#strictness) | `lint` |
| `build` | required | the code type-checks or compiles | `types` |
| `test` | required | every test passes, with a fixed time zone and `CI=true` | `tests` |
| `unused` | required | no unused file, export or dependency | rules |
| `advisories` | required | no dependency with a known advisory, against a database no older than its limit | rules |
| `licences` | required | every dependency's licence is on the allowed list | rules |
| `sources` | required | every dependency comes from an allowed registry, none from git | rules |
| `docs` | optional | the API docs build, without a warning at `error` | `tests` |
| `coverage` | optional | which lines no test reaches, as a report | CI |
| `mutation` | optional | the tests catch changes to the code a change touched | CI |
| `artifact` | optional | the built artifact is valid, within its size budget, and its interface is as committed | its own part |

A project whose toolchain lacks a required gate fails `check`
(`missingGates` in `src/toolchains/toolchain.ts`). One step may
satisfy several gates: a compiler-backed linter is also the build gate, one supply-chain tool can
cover advisories, licences and sources.

## Adding a language

A language is two things, and nothing else in the harness changes:

1. **A shape**, `shapes/<name>/project/` and `shapes/<name>/repo/`, with its entry in `SHAPES`
   (`src/shape.ts`) naming its `toolchain`. The project pieces are the language's config files
   and a minimal project that passes every gate; `new-app` and `stubs` render them like any shape.
2. **A toolchain module**, `src/toolchains/<id>.ts`, implementing `Toolchain` and listed in
   `src/toolchains/index.ts`:

| Member | Holds |
|---|---|
| `id` | the name the shape gives in `toolchain` |
| `markers` | the files that mark a project of this language |
| `affects` | the globs whose change can change a result, for `check --changed` |
| `configs` | the config files the shape writes; a drift rule compares a product's copies |
| `tools` | each tool binary at an exact version, with its SHA-256 per platform |
| `steps(project)` | every step of every gate: command, environment, the gates it satisfies, its lane, whether a pass may be cached, `check` or CI only, and an optional output snapshot or size budget |
| `fixes(project)` | the steps of `check --fix` |

`check`, `affected` and the CLI only iterate the toolchains found in the projects and run their
steps. Steps in one lane run one after another (they share a lock, such as a build directory);
lanes and steps without one run side by side, beside the other languages' tools.

## Strictness

`check.lint` in `harness.config.ts` sets how lint findings count, for every language of the repo:

```ts
export default defineConfig({
  product: { … },
  projects: [
    project('app', shape('rust-wasm'), {
      artifacts: [
        {
          path: 'target/wasm32-wasip2/release/app.wasm',
          maxBytes: 2_000_000,
          interfaceSnapshot: 'wit/app.snapshot.wit',
        },
      ],
    }),
  ],
  check: { lint: 'warn' },
});
```

A project's `artifacts` are what the `artifact` gate builds and checks: each file within its
`maxBytes`, its size printed with the change since the last run, and its printed interface equal
to the committed `interfaceSnapshot`. `check --only artifact` runs that part alone; `--ci` adds
the CI-only steps (coverage, mutation on the change), `--offline` runs on what is already fetched.

| Setting | Lint findings | Who |
|---|---|---|
| `'error'` (default) | fail `check` and CI | the harness, the platform, the kit, every repo of ours |
| `'warn'` | printed, `check` passes | the default of the shapes customers get (`rust-wasm`, `rust-native`); the customer may switch to `'error'` |

- **Only style, pedantic and restriction lints follow the switch.** Formatting, compile and type
  errors, the linters' deny-by-default lints (rustc's, Clippy's `correctness` group), tests,
  unused code and dependencies, advisories, licences and sources fail in both. A language's
  config keeps them failing at `'warn'`: a loosening needs its reasoned form (in Rust
  `#[expect]`, as `Cargo.toml` denies `#[allow]` at both levels).
- **Agents leave zero warnings in both.** A `check` run inside a coding agent's session
  (`CLAUDECODE=1`, which Claude Code sets in its shells, or `LOOPFACTORY_AGENT=1` for another
  agent) uses `'error'` whatever the repo says (`effectiveLint` in
  `src/toolchains/toolchain.ts`). CI runs at the repo's level, except on a pull request an agent
  may have written, which it runs at `'error'`: the plan job reads every commit of the pull
  request with the full history and passes `LOOPFACTORY_AGENT_PR` to the other jobs; a commit
  with a `Claude-Session` trailer marks an agent's, and a run that cannot see all commits (a
  shallow clone without the plan job's answer) counts as one. An agent other than Claude Code is
  covered only where its runs set `LOOPFACTORY_AGENT=1`: the harness's eval runs do, the runner
  images must. A `warn` repo's `AGENTS.md` states the duty meanwhile.
- A new repo gets the line from its shapes (`lint` in `SHAPES`). The level is the repo's, so the
  strictest shape decides: a repo with one project of a shape at `'error'` writes none.

## Rules for every language

- **Warnings are errors for our code.** A linter may warn in the editor and the red phase; at
  `'error'` `check` allows none, and an agent's run is always at `'error'`.
- **Loosening is local and carries a reason,** in the language's own form, and `check` lists
  every loosening with its reason. A loosening that no longer suppresses anything is red, so the
  baseline only shrinks.
- **Configs a language cannot extend are copies from the shape,** kept in line by a drift rule;
  a product may be stricter, and fills only the lists marked as its own.
- **Everything is pinned.** The toolchain at an exact version; every tool binary at an exact
  version and SHA-256; every dependency exactly, in a committed lockfile that every command
  honours. Another version is a finding, never a silent pass.
- **Offline from a mirror.** Dependencies through the product's registry mirror, tool binaries
  and the toolchain from the mirror, the advisory database from a mirror with a staleness limit.
  Once fetched, a check needs no network.
- **Red first.** A new test must fail on an assertion before the code exists; a crash, a compile
  error or a panic from a stub is not red. The language provides a stub form that returns a
  plain value.
- **Mutation on the diff, a minimum per file.** Each PR mutates the code it touched; the minimum
  scores per file live in `mutation.targets` of `harness.config.ts`, the same for every
  language. Coverage is a report for agents, not a gate.
- **Results are cached on the files, the command and its environment** (`stepKey`). Whatever
  changes a step's result, such as the effective lint level, shows in its command or
  environment, so a pass at `'warn'` is never reused at `'error'`. A step whose result depends on
  more (an advisory database, the clock) is not cached.

## The local loop and CI

| Run | What | Budget, warm |
|---|---|---|
| `check --changed` while working | the gates of the changed projects, the CI-only ones left out | under a minute |
| `check` before a PR, and CI | every project, every `check` step | a few minutes |
| CI on a PR | `check`, mutation on the diff, coverage report, the product's smoke tests | under 15 minutes |
| Weekly | full mutation; advisories against a fresh database | no limit |

Up: [guides](index.md).
