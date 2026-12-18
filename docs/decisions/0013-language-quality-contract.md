---
type: decision
title: A quality contract per language, filled first by Rust for wasm components
status: accepted
date: 2026-12-18
---

# 0013. A quality contract per language, filled first by Rust for wasm components

Accepted, owner 2026-12-18: the Rust stack as proposed, and strictness per repo: our repos use
`error`, customer apps default to `warn` and can be switched, the deny-by-default groups always
fail, and agents always leave zero warnings; and three speed defaults: `opt-level = 2` for
dependencies in the dev profile, mold for native Linux builds only, and sccache in CI but off
locally (read-only on agents' and developers' machines) ([owner decisions](#owner-decisions-2026-12-18)).
The shape `rust-wasm` and the toolchain interface with its Rust module are in the repo; `check`
does not run them yet ([step 22](../plan/build/step-22-toolchains.md)).
The general rules are in the [quality contract](../guides/quality-contract.md), the Rust
configs and their reasons in the [Rust guide](../guides/rust.md).

## Context

The harness gives a TypeScript repo one `check` with lint, format, types, tests, unused code, a
secret scan and pinned tools ([ADR 0003](0003-oxlint-oxfmt-knip.md),
[ADR 0005](0005-enforcement-check-and-rulesets.md)). All of it is written for Bun: `check.ts`,
`affected.ts` and the shapes name Oxlint, oxfmt, `tsc` and `bun test` directly.

The first product now writes its new apps in Rust, compiled to `wasm32-wasip2` components for
wasmCloud 2.14.0, from a template in the public kit. That template pins a toolchain, a few
restriction lints and its crates, but its checks live in one CI workflow, not in `check`.
Nothing scans its licences or advisories, finds an unused crate, measures its tests or validates
the component. The same product decided that apps use only a short curated list of crates at
exact pins from its own registry mirror, because a `build.rs` script or a procedural macro runs
arbitrary code at build time; every tool binary must come the same way, pinned by hash, as
`gitleaks` is.

The owner wants a third language later to need nothing but its own files.

## Decision

### 1. The contract every language fills

| Gate | Kind | Proves |
|---|---|---|
| `format` | required | the code is in the formatter's form |
| `lint` | required | no linter finding at the repo's lint level (section 2) |
| `build` | required | the code type-checks or compiles |
| `test` | required | every test passes |
| `unused` | required | no unused file, export or dependency |
| `advisories` | required | no dependency with a known advisory, against a fresh enough database |
| `licences` | required | every dependency's licence is allowed |
| `sources` | required | every dependency comes from an allowed registry |
| `docs`, `coverage`, `mutation`, `artifact` | optional | API docs, a coverage report, mutation on the diff, a valid artifact within budget |

The rules that hold for every language: a loosening is local,
carries a reason and is red once it suppresses nothing; configs a language cannot extend are
copies from the shape with a drift rule; toolchain, tools and dependencies are pinned exactly
(tools by SHA-256) and run offline from a mirror; tests are red first; mutation runs on the diff
with a minimum per file; coverage is a report.

### 2. Strictness is a setting of the repo

`check.lint` in `harness.config.ts` is `'error'` or `'warn'` and applies to every language.

- **`error`** (the default; the harness, the platform, the kit and every repo of ours): a lint
  finding fails `check`, in Rust through `-D warnings`.
- **`warn`** (what the shapes customers get write into a new repo): `check` and CI print the
  findings and pass. The customer can switch to `error`.
- **Always errors, in both:** formatting, compile and type errors, the linters' deny-by-default
  lints (rustc's, and Clippy's `correctness` group), tests, unused code and dependencies,
  advisories, licences and sources. Only style, pedantic and restriction lints follow the switch.
- **Agents leave zero warnings in both.** A run of `check` inside a coding agent's session
  (`CLAUDECODE=1`, or `LOOPFACTORY_AGENT=1`) uses `error` whatever the repo says
  (`effectiveLint`). That covers an agent that runs `check` itself, and only once step 22 wires
  `effectiveLint` into `check`; until then the new repo's `AGENTS.md` says it. CI in a `warn`
  repo does not catch an agent's warnings, since CI runs at the repo's level, and an agent other
  than Claude Code is covered only where its runs set `LOOPFACTORY_AGENT=1`: the harness's own
  agent runs and runner images must set it, and step 22 plans `error` in CI for an agent's pull
  request.

### 3. A language is a shape plus a toolchain module

- **The shape** (`shapes/<name>/project` and `repo`, an entry in `SHAPES` with its `toolchain`)
  holds the language's config files and a minimal project that passes every gate.
- **The toolchain module** (`src/toolchains/<id>.ts`, listed in `src/toolchains/index.ts`)
  implements one interface: `markers`, `affects`, `configs`, `tools`, `steps(project)` and
  `fixes(project)`. A step names its command, environment, the gates it satisfies, a lane for
  steps that share a lock, whether a pass may be cached, whether it runs in `check` or CI only,
  and an optional output snapshot or size budget.
- `check`, `affected` and the CLI iterate the toolchains of a repo's projects and hold no
  language knowledge. Bun moves behind the same interface in step 22; its missing gates
  (advisories, licences, sources) become visible there.

### 4. Rust fills it

| Gate | Rust |
|---|---|
| `format` | `rustfmt`, stable options only |
| `lint`, `build` | `clippy` for the host and `wasm32-wasip2`, with `-D warnings` at `error`: the default groups, `pedantic` as a group, fourteen restriction picks, `unsafe_code` and `#[allow]` denied |
| `test` | `cargo-nextest` and doc tests; `insta` and `proptest` as dev-dependencies |
| `docs` | rustdoc lints, with `-D warnings` at `error` |
| `unused` | `cargo-machete` |
| `advisories`, `licences`, `sources` | `cargo-deny` with a mirrored RustSec database, permissive licences, bans with a build-script allow list, sources limited to crates.io served by the mirror |
| `artifact` | release build, `wasm-tools validate`, a committed `component wit` snapshot, a size budget |
| `coverage`, `mutation` | `cargo-llvm-cov`; `cargo-mutants --in-diff` |

- **Levels.** Lints are `warn` in `Cargo.toml`, so the red phase of a test still compiles and
  `cargo-mutants` can build its mutants; `check` adds `-D warnings` at `error`. The file does not
  name `clippy::all`, whose `warn` would lower the deny-by-default `correctness` group. Four lints
  are `deny` at both levels: the two `unsafe` lints, and `allow_attributes` with
  `allow_attributes_without_reason`, so a deny-by-default lint is not silenced by a bare
  `#[allow]` in a `warn` repo either.
- **Loosening** is `#[expect(lint, reason = "…")]`; `allow_attributes` refuses an outer
  `#[allow]` at both levels, and an expectation that stops firing is a warning, so the ratchet
  comes from the compiler. Clippy does not check an inner `#![allow(…, reason = "…")]`; the
  `loosened` rule of step 22 lists it with every `#[expect]`, so no loosening goes unseen.
- **`unsafe_code` is `deny`, not `forbid`,** because the WIT bindings that `wit-bindgen`
  generates hold `unsafe` code and only their module may expect it.
- **Toolchain:** `rust-toolchain.toml` with an exact channel (1.100.1), its dist manifest pinned
  by hash; MSRV equals that channel. `Cargo.lock` is committed; cargo runs `--locked`, offline
  `--frozen`.
- **Components** are tested natively against fakes in every `check`, and as a component under
  `wash dev` in the product's CI smoke test.

## Owner decisions (2026-12-18)

- The Rust stack of section 4 is accepted.
- Accepted as recommended: Clippy's `pedantic` as a whole group; lints at `warn` in
  `Cargo.toml`; config copies with a drift rule; `cargo-vet` only where a crate is admitted to the
  mirror.
- Speed defaults, confirmed: `[profile.dev.package."*"] opt-level = 2` in the shape (a shared prebuilt
  build cache must use the same profile); mold for native Linux builds only, set in build images
  or the environment; sccache in CI and on build runners, which alone write it, read-only on
  agents' and developers' machines, off for local builds. Not adopted: wild, Cranelift and the nightly parallel frontend; `cargo-hakari`
  only past about 5 crates or on duplicate feature builds
  ([Rust guide, speed](../guides/rust.md#speed)).
- Strictness is the per-repo setting of section 2, `error` for our repos and `warn` for the
  shapes customers get, with the listed gates errors in both, and agents always at `error`.

## Options considered

- **Keep the checks in each product's CI workflow** (the template's state): a second gate beside
  `check`, no caching, no supply-chain checks. Rejected.
- **Rust steps written into `check.ts` and `affected.ts` directly,** as the Bun tools are: less
  code now, but every language after it edits the core again. Rejected for the toolchain
  interface.
- **A language as a plugin package outside the harness:** looser still, but a second release and
  pin per language for no current need. Rejected; a module in the harness is enough.
- **One strictness for every repo:** `error` everywhere would make a customer's first lint a
  red build; `warn` everywhere would let our own repos drift. Rejected for the per-repo setting.
- **Clippy groups.** Large projects pick single lints on top of the default groups: Bevy about
  twenty pedantic and restriction lints, Embark's shared list a longer one. That suits a large
  existing codebase. A new repo has nothing to fix, so `pedantic` as a whole group with its two
  noisy lints allowed is stricter at the same cost. `nursery` is off (false positives);
  `restriction` is never a group (Clippy warns against it); `cargo` targets published crates.
- **`#![forbid(unsafe_code)]`:** breaks on the generated bindings; a pure library crate may still
  add it.
- **`cargo-udeps`** needs a nightly toolchain; **`unused_crate_dependencies`** fires per build
  target, so integration tests report the library's dependencies. Both rejected for
  `cargo-machete`.
- **`cargo-audit` beside `cargo-deny`:** the same RustSec database; one tool fewer. Rejected.
- **`cargo-vet`:** a reviewed-audit ledger with imports from Mozilla, Google and the Bytecode
  Alliance, the last covering much of the wasm toolchain. It fits where crates are admitted to the
  mirror, not each app's `check`; proposed there later, at one diff review per crate bump.
  **cargo-crev:** little coverage of the crates in question. Rejected.
- **`no_std` components:** `wasm32-wasip2` has `std`, and an embedded frontend dominates the size.
  Only if a size budget fails.
- **Component tests in an own wasmtime embedding:** need fakes of the host's own interfaces and compile
  wasmtime into the test build. Deferred until the fakes miss a failure.

## Costs

- **Harness work:** step 22: the runner that iterates toolchains, the Bun module, the drift and
  supply-chain rules, the tool pins and the cache keys, and Rust runners for `red` and `mutate`.
  The interface, the Rust module and the shape are done.
- **Mirror:** about ten tool binaries per platform per version set, the toolchain for two hosts
  and the `wasm32-wasip2` target, and the advisory database; `insta`, `proptest` and their trees
  join the curated list as native-only crates.
- **Time per change:** a warm `check --changed` under a minute for a template-sized app; a full
  `check` adds the release build of the component (about one to three minutes with `lto`);
  mutation on the diff adds minutes per PR in CI; a cold build without the prebuilt dependency
  cache takes several minutes.
- **Friction:** `pedantic` and the restriction picks produce findings an agent must fix or expect
  with a reason. A toolchain bump can add lints: one PR that fixes or expects them.

## Consequences

- A third language is a shape and a module; the contract says what it must provide.
- A Rust product gets the same one `check`; the template's CI steps move into it.
- A `cargo` shape never lands in a Bun host by placement (the toolchains differ), so Rust apps get
  repos of their own until placement learns mixed hosts.
- Tool facts were read from the projects' documentation and releases on 2026-12-18; the lints and
  configs were run on Rust 1.96 only. The [Rust guide](../guides/rust.md#unverified) lists what
  step 22's spike must settle first.

Up: [decisions](index.md).
