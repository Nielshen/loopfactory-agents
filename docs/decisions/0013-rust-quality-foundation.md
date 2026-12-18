---
type: decision
title: The Rust quality foundation, first for wasm components
status: proposed
date: 2026-12-18
---

# 0013. The Rust quality foundation, first for wasm components

Proposed, not accepted and not built. Configs and commands are in the
[Rust guide](../guides/rust.md); the wiring into `check` is
[step 22](../plan/build/step-22-rust-check.md).

## Context

The harness gives a TypeScript repo one `check` with lint, format, types, tests, unused code, a
secret scan and pinned tools ([ADR 0003](0003-oxlint-oxfmt-knip.md),
[ADR 0005](0005-enforcement-check-and-rulesets.md)). The first product now writes its new apps in
Rust, compiled to `wasm32-wasip2` components for wasmCloud 2.14.0, from a template in the public
kit. That template already pins a toolchain, a few restriction lints and its crates, but its
checks live in one CI workflow (`cargo fmt --check`, `cargo clippy -D warnings`, `cargo test`, a
wasm clippy run and a smoke test under `wash dev`), not in `check`. Nothing scans its licences or
advisories, finds an unused crate, measures its tests or validates the component.

The same product decided that apps use only a short curated list of crates at exact pins, served
from its own registry mirror, because a `build.rs` script or a procedural macro runs arbitrary
code at build time. Every tool binary the checks need must come the same way: mirrored and pinned
by hash, as `gitleaks` is today.

Cargo has no config inheritance across repos: `[workspace.lints]`, `rustfmt.toml`, `clippy.toml`
and `deny.toml` cannot `extend` a shared package the way `oxlint.config.ts` does.

## Decision (proposed)

| Job | Tool | Gate |
|---|---|---|
| Format | `rustfmt` (`cargo fmt --check`), stable options only | `check`, local and CI |
| Lint | `clippy` with `-D warnings`: `all` and `pedantic` groups, fourteen restriction picks, `unsafe_code` denied; for the native and the `wasm32-wasip2` target | `check` |
| Docs | rustdoc lints with `-D warnings` (`cargo doc --no-deps`), doc tests (`cargo test --doc`) | `check` |
| Tests | `cargo-nextest`; `insta` snapshots and `proptest` as dev-dependencies where a test needs them | `check` |
| Red first | `loopfactory red` on nextest's JUnit report: a new test fails on an assertion, not on a panic from a stub | the TDD loop |
| Mutation | `cargo-mutants --in-diff` behind `loopfactory mutate`, per-file minimum scores | PR, weekly in full |
| Coverage | `cargo-llvm-cov`, a report for agents, no global threshold | CI, on request |
| Unused crates | `cargo-machete` (text scan, no `cargo metadata`) | `check` |
| Supply chain | `cargo-deny`: advisories from a mirrored RustSec database, licences, bans, sources; `Cargo.lock` committed; every cargo call `--locked` | `check` |
| Toolchain | `rust-toolchain.toml` with an exact channel, its dist manifest pinned by hash; MSRV equals that channel | `check` (config rule) |
| Component | release build, `wasm-tools validate`, a committed snapshot of `wasm-tools component wit`, a size budget | `check` |
| Tool binaries | every binary at an exact version and SHA-256, from the product's mirror | `check` refuses another version |

- **Every lint is an error at the gate, a warning in the file.** Lints are `warn` in
  `[workspace.lints]` and `check` runs with `-D warnings`, so the red phase of a test still
  compiles and `cargo-mutants` builds its mutants; only `unsafe_code` and `unsafe_op_in_unsafe_fn`
  are `deny` everywhere. This is the Rust form of "every rule at `error`, no `warn` level" of
  ADR 0003.
- **Loosening is `#[expect(lint, reason = "…")]`.** `allow_attributes` and
  `allow_attributes_without_reason` are on, so a lint is switched off only by an expectation with
  a reason, and an expectation that no longer fires is itself a warning: the loosening ratchet of
  ADR 0003 comes from the compiler, no baseline file is needed. `check` lists the expectations
  with their reasons, as it prints `loosen()` lines.
- **`unsafe_code` is `deny`, not `forbid`.** The WIT bindings that `wit-bindgen` generates hold
  `unsafe` code, and `forbid` cannot be lifted for their one module. The bindings module is the
  only place with an expectation for it.
- **Configs are copies with a drift rule.** `setup` writes the harness's `rustfmt.toml`,
  `clippy.toml`, `.config/nextest.toml`, `deny.toml` and `[workspace.lints]` into the product; a
  `rust-config` rule fails when they differ from the harness's, except where a product is stricter
  or names its own lists (allowed build scripts, banned crates, skipped duplicates).
- **Offline from the mirror.** Crates come through source replacement to the product's sparse
  registry mirror; the advisory database from a git mirror with a staleness limit; the toolchain
  from a mirrored dist server with its channel manifest pinned by hash; tool binaries from the
  mirror, pinned by SHA-256 as `GITLEAKS_VERSION` is. `check` runs with `--locked`, and with
  `--offline` once the crates are fetched.
- **Components are tested natively against fakes in every `check`,** and as a component under
  `wash dev` in the product's CI smoke test. An own wasmtime host for component tests comes only
  after a failure that the fakes missed.

## Options considered

- **Keep the checks in each product's CI workflow** (the template's state): no new code in the
  harness, but a second gate beside `check`, no caching, and nothing for licences, advisories,
  unused crates or the component itself. Rejected.
- **Clippy groups.** Large projects pick single lints on top of the default groups: Bevy about
  twenty pedantic and restriction lints, Embark's shared list a longer one. That suits a large
  existing codebase. A new repo has nothing to fix, so `pedantic` as a whole group with its two
  noisy lints allowed by name is stricter at the same cost. `nursery` holds lints with known
  false positives and is off. `restriction` is never a group (Clippy itself warns against it);
  only picks are on: the five the template already denies, the other panic paths, output, the
  expectation rule and exhaustive matches. `cargo` is off: its metadata lints target published
  crates.
- **`#![forbid(unsafe_code)]` per crate:** stronger, but breaks on the generated bindings.
  Rejected for the workspace; a pure library crate may still add it.
- **`cargo-udeps` instead of `cargo-machete`:** more exact, but needs a nightly toolchain beside
  the pinned stable one. **`unused_crate_dependencies`:** fires per build target, so every
  integration test reports the library's dependencies. Both rejected; machete's text scan is
  fast and works offline, and its rare false positive is named in
  `[package.metadata.cargo-machete]`.
- **`cargo-audit` beside `cargo-deny`:** the same RustSec database; one tool fewer. Rejected.
- **`cargo-vet`:** a reviewed-audit ledger with imports from Mozilla, Google and the Bytecode
  Alliance, the last covering much of the wasm toolchain. It fits where crates are admitted to the
  mirror (the curated list), not each app's `check`, and starts with an exemption list that is
  ratcheted down. Proposed for the admission step later; it costs one diff review per crate bump.
  **cargo-crev:** a web of trust with little coverage of the crates in question. Rejected.
- **A shared config crate or a `cargo` alias in place of copies:** Cargo reads lints only from
  the manifest, and `rustfmt` and `clippy` read their files from the project. Copies plus a drift
  rule are the only form that editors, `rust-analyzer` and agents all see.
- **`no_std` components:** `wasm32-wasip2` has `std`, and an app's embedded frontend dominates
  its size. Not by default; a product reaches for it only when a size budget fails.
- **Component tests in an own wasmtime embedding:** they would test the host adapter, but need a
  fake `wasmcloud:nats` host and compile wasmtime into the test build. Deferred, as above.

## Costs

- **Harness work:** step 22, about the size of step 2a's tool part: detection, three tool
  wrappers, two rules, the tool pins and the result-cache keys; `red` and `mutate` gain a Rust
  runner each.
- **Mirror:** about ten tool binaries per platform per version set, the toolchain for two hosts
  and the `wasm32-wasip2` target, and the advisory database. The dev-dependencies (`insta`,
  `proptest` and their trees) join the curated list as native-only crates.
- **Time per change:** a warm local `check --changed` stays under a minute for a template-sized
  app; a full `check` adds the release build of the component (about one to three minutes with
  `lto`); mutation on the diff adds minutes per PR in CI; a cold build without the prebuilt
  dependency cache takes several minutes.
- **Friction:** `pedantic` and the restriction picks produce findings an agent must fix or
  expect with a reason. A toolchain bump can add lints; it is one PR that fixes or expects them,
  as a harness tag bump is for TypeScript.

## Consequences

- A Rust product gets the same one `check`; the template's CI steps move into it.
- The facts above were read from the tools' documentation on 2026-12-18 and not run; the
  [guide](../guides/rust.md#unverified) lists what step 22's spike must settle first.

Up: [decisions](index.md).
