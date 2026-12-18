---
type: plan
title: "Step 22: Rust in check (proposed)"
---

# Step 22: Rust in check (proposed)

Proposed with [ADR 0013](../../decisions/0013-rust-quality-foundation.md); the configs are in the
[Rust guide](../../guides/rust.md). Plan only; nothing is built.

- **Spike first:** the guide's [unverified](../../guides/rust.md#unverified) points, on a copy of
  the kit's `wasm-app` template; the result goes to `docs/spikes/` and can reopen single points
  of the ADR.
- **Detection:** a project is a Cargo workspace when its directory (the root, or a `projects`
  entry of `harness.config.ts`) holds a `Cargo.toml` with `[workspace]` or `[package]`. Without
  one nothing below runs and nothing is reported.
- **Tools, in the existing parts** so `--only` and the CI jobs stay as they are:
  - `format`: `cargo fmt --check` (`--fix`: `cargo fmt`);
  - `lint`: `cargo clippy --locked --all-targets -- -D warnings` for the host target and
    `cargo clippy --locked --target wasm32-wasip2 -- -D warnings`;
  - `types`: nothing extra, clippy compiles;
  - `tests`: `cargo nextest run --locked --profile ci` with `TZ=UTC` and `CI=true`, then
    `cargo test --doc --locked`, then `cargo doc --no-deps --locked` with `RUSTDOCFLAGS=-D warnings`;
  - a new part `component`: the release build for `wasm32-wasip2`, `wasm-tools validate`, the
    `component wit` snapshot and the size budget, for each component listed in
    `harness.config.ts` (`rust.components: [{ wasm, maxBytes }]`, the path relative to the project).
- **Order.** Cargo locks its `target/` directory, so the steps that build (clippy, tests, doc,
  component) run one after another in one chain; fmt, machete and deny run beside that chain, and
  beside the TypeScript tools.
- **Rules:** `rust-deps` (`cargo machete`, default mode: `--with-metadata` may rewrite
  `Cargo.lock`); `rust-supply-chain` (`cargo deny --locked check`, with `--disable-fetch` when
  `CARGO_NET_OFFLINE` is set); `rust-config` (the copied configs match the harness's, a product
  stricter or naming its own lists; `rust-toolchain.toml` names an exact channel; `Cargo.lock` is
  tracked); the `loosened` rule also lists every `#[expect(…, reason = …)]`.
- **Tool pins:** a table of version and SHA-256 per platform for each binary, read from
  `LOOPFACTORY_RUST_TOOLS` or `PATH`; another version is a finding, as for `gitleaks`.
  `CONTRIBUTING.md` and `setup` say how to fetch them from the mirror.
- **Cache:** the result cache keys a Rust tool like a TypeScript one: the files git sees (with
  `Cargo.lock`, `rust-toolchain.toml` and the configs) and the arguments. `target/` is ignored
  and is cargo's own cache. Advisories depend on the database, not the files, so
  `rust-supply-chain` is a rule and runs every time, offline in about a second.
- **`--changed`:** any changed `*.rs`, `Cargo.*`, `wit/**`, `.cargo/**`, `build.rs`,
  `rust-toolchain.toml` or Rust config file in a project runs that project's whole Cargo
  workspace; per-crate selection only if a product's times show the need.
- **`red` and `mutate`:** a Rust runner each. `red` runs the named test binaries' tests under
  nextest with JUnit output and accepts assertion failures only; `mutate` runs
  `cargo mutants --in-diff` for the targets of `mutation.targets` and scores them as for
  TypeScript.
- **`setup` and `new-app`:** write the configs of the guide; the kit's template carries them.
- **Done when:** a fixture Cargo workspace with one component is green; one finding per tool and
  rule turns it red (a format diff, an `unwrap`, a failing test, a doc warning, an unused crate, a
  git dependency, a GPL crate, a changed import in the WIT snapshot, a component over budget); a
  second `check` on unchanged files runs no Rust tool; offline with the crates fetched, it is
  green.
- **Test:** `bun test` with the fixture workspace; the Rust toolchain and tools as pinned, in CI.
- **Eval cases:** none; no skill or agent text changes.
- **Reads:** [section 4](../coding-standards.md), [step 2a](step-02a-check.md),
  [step 13](step-13-quality-tools.md).

Up: [build plan](index.md).
