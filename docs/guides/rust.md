---
type: guide
title: Rust in a loopfactory product
description: How Rust fills the quality contract, for wasm32-wasip2 components on wasmCloud 2.14.0 and for native binaries, with the reasons behind each config of the rust-wasm shape, what differs in rust-native and how it runs offline from a mirror.
---

# Rust in a loopfactory product

Accepted with [ADR 0013](../decisions/0013-language-quality-contract.md) (owner, 2026-12-18).
This guide fills the language-agnostic [quality contract](quality-contract.md) for Rust. The configs are the project
pieces of the shape `rust-wasm` (`shapes/rust-wasm/project/`); the steps are the toolchain module
`src/toolchains/cargo.ts`, which `check` runs ([step 22](../plan/build/step-22-toolchains.md)).
Versions were read from each project's releases on 2026-12-18.

The first target is an app written in Rust and compiled to a `wasm32-wasip2` component for
wasmCloud 2.14.0, as in the kit's `wasm-app` template: the routes on plain types, tested
natively against in-memory fakes; one `host` module, compiled for `wasm32` only, the sole place
that sees the WIT bindings. The second is a service compiled to a native binary, the shape
`rust-native`; what differs there is in [its own section](#the-shape-rust-native).

## How Rust fills the gates

| Gate | Rust step (`src/toolchains/cargo.ts`) |
|---|---|
| `format` | `cargo fmt --check` |
| `lint`, `build` | `cargo clippy --locked --all-targets`, and again with `--target wasm32-wasip2`; `-- -D warnings` at `error` |
| `test` | `cargo nextest run --locked`, then `cargo test --doc --locked` (nextest runs no doc tests) |
| `docs` | `cargo doc --no-deps --locked`; `RUSTDOCFLAGS=-D warnings` at `error` |
| `unused` | `cargo machete` |
| `advisories`, `licences`, `sources` | `cargo deny --locked --workspace check` (bans included), never cached |
| `artifact` | `cargo build --release --target wasm32-wasip2`, its size budget, `wasm-tools validate`, `wasm-tools component wit` against a committed snapshot |
| `coverage` | `cargo llvm-cov nextest`, CI only |
| `mutation` | `cargo mutants --in-diff <diff> --test-tool nextest --cap-lints=true`, CI only |

Offline, every `--locked` becomes `--frozen` and `cargo deny` gets `--offline`. The steps that
build share cargo's `target/` lock and run in one lane; fmt, machete and deny run beside it.

**Strictness** is the repo's `check.lint` ([contract](quality-contract.md#strictness)). The shape
`rust-wasm` is what customers get, so a new repo of it starts at `'warn'`: Clippy and rustdoc
print their findings and pass. Our repos run at `'error'`, and so does every agent's run. In both,
rustc's and Clippy's deny-by-default lints (the `correctness` group) fail the build, as do
formatting, tests, `cargo-machete` and `cargo-deny`; checked on Rust 1.96: at `'warn'` a style
finding passes and a `correctness` finding (`absurd_extreme_comparisons`) fails.

## The tools

| Tool | Version | Ships as |
|---|---|---|
| Rust toolchain with `rustfmt` and `clippy` | 1.100.1 | dist manifest pinned by SHA-256 |
| `cargo-nextest` | 0.9.154 | release archive with `.sha256` |
| `cargo-deny` | 0.22.3 | release archive with `.sha256` |
| `cargo-machete` | 0.10.1 | release archive with `.sha256` |
| `wasm-tools` | 1.264.0 | release archive, no checksum file |
| `cargo-llvm-cov` | 0.9.4 | release archive, no checksum file |
| `cargo-mutants` | 27.1.0 | archive for x86_64 only; built from source for Apple silicon |
| `wash` | 2.14.0 | release binary, for the product's smoke test |

Where a project publishes no checksum, the hash is taken once when the archive enters the
mirror. `insta` 1.49.0 and `proptest` 1.12.0 are dev-dependencies, not tools; `cargo-insta` is
not needed, as a snapshot is accepted with `INSTA_UPDATE=always` and reviewed in the git diff.

## rust-toolchain.toml

An exact channel and the component target ([the file](../../shapes/rust-wasm/project/rust-toolchain.toml)).
The MSRV is this channel: `rust-version` in `Cargo.toml` names its minor version, and Clippy
reads it from there. rustup checks each component against the channel manifest, so CI pins that
manifest's SHA-256 and compares the hashes rustup used with it, as the kit's workflow already
does. The coverage job adds `llvm-tools` for its run.

## Cargo.toml: lints and profiles

[The template](../../shapes/rust-wasm/project/Cargo.toml.tmpl) holds `[workspace.lints]` and the
release profile. Every lint name is known at the pinned Rust 1.100.1: the fixture test
`src/toolchains/rust-wasm-lists.test.ts` reads `cargo clippy -- -W help` and `rustdoc -W help`
in a rendered project and finds each name of the file there.

- **Levels.** Lints are `warn` in the file, so the red phase of a test still compiles and
  `cargo-mutants` can build its mutants; at `'error'` `check` passes `-D warnings`. Seven lints
  are `deny` at both levels: `unsafe_code`, `unsafe_op_in_unsafe_fn`, `allow_attributes`,
  `allow_attributes_without_reason`, and `disallowed_methods`, `disallowed_types` and
  `disallowed_macros`, which carry the architecture's rules (below), so a boundary holds in a
  `'warn'` repo too. The two `allow_attributes` lints keep the deny-by-default lints failing at
  `'warn'`: without them, a bare `#[allow(clippy::absurd_extreme_comparisons)]` or
  `#[allow(unsafe_code)]` passes a `warn` run (checked with Rust 1.96 on 2026-12-18; with them
  it fails).
- **Groups.** Clippy's default groups as they come: `correctness` denies, `suspicious`, `style`,
  `complexity` and `perf` warn. The file does not name `clippy::all`: setting it to `warn` would
  lower `correctness` too. `pedantic` is on as a group, with `priority = -1` so a single lint
  overrides it; `must_use_candidate` and
  `missing_errors_doc` are allowed. `nursery` is off as a group, as its lints have known false
  positives, and on as sixteen picks that are precise in practice: `use_self`, `or_fun_call`,
  `needless_collect`, `iter_with_drain`, `collection_is_never_read`,
  `debug_assert_with_mut_call`, `suspicious_operation_groupings`, `trait_duplication_in_bounds`,
  `type_repetition_in_bounds`, `derive_partial_eq_without_eq`, `equatable_if_let`,
  `fallible_impl_from`, `string_lit_as_bytes`, `clear_with_drain`,
  `significant_drop_in_scrutinee` (the fakes hold a `Mutex`) and `cognitive_complexity`.
  `restriction` is never a group (Clippy itself warns against it), only picks: the five the
  kit's template already denied (`unwrap_used`, `expect_used`, `panic`, `indexing_slicing`,
  `dbg_macro`), the other panic paths (`todo`, `unimplemented`, `unreachable`, `string_slice`),
  output (`print_stdout`, `print_stderr`), the expectation rule (`allow_attributes`,
  `allow_attributes_without_reason`), exhaustive matches (`wildcard_enum_match_arm`), the three
  `disallowed_*` lists, and:

  | Group | Lints | Why |
  | --- | --- | --- |
  | Lossy or silent conversions | `as_conversions`, `lossy_float_literal`, `float_cmp_const` | a truncating `as` is how a sequence or size goes wrong; use `From` and `TryFrom` |
  | Dropped results and errors | `let_underscore_must_use`, `map_err_ignore`, `unused_result_ok`, `try_err`, `unwrap_in_result`, `panic_in_result_fn`, `get_unwrap` | an error path that disappears |
  | Shared state, no work after the response | `rc_buffer`, `rc_mutex`, `clone_on_ref_ptr`, `mem_forget`, `infinite_loop`, `exit` | the `Send` lesson of the K2 spike |
  | One way to write a thing | `if_then_some_else_none`, `rest_pat_in_fully_bound_structs`, `same_name_method`, `str_to_string`, `empty_structs_with_brackets`, `unneeded_field_pattern`, `renamed_function_params`, `missing_assert_message`, `self_named_module_files`, `use_debug`, `undocumented_unsafe_blocks`, `multiple_inherent_impl`, `excessive_nesting` | agents' code looks alike |

  `tests_outside_test_module` is not taken: at 1.100.1 it fires on every `#[test]` of an
  integration test under `tests/` and inside `proptest!`, 168 times in the kit's two templates,
  where a test module is no clearer. `missing_assert_message` stays quiet in tests. `cargo` is
  off; its lints target published crates.
- **rustc and rustdoc.** `missing_docs`, `missing_debug_implementations` (the Rust API
  guidelines' C-DEBUG), `unreachable_pub`, `unused_qualifications`, `let_underscore_drop`, the
  trivial casts, the lifetime lints (`single_use_lifetimes`, `unused_lifetimes`,
  `redundant_lifetimes`), `unused_macro_rules`, `unit_bindings`, `non_ascii_idents`,
  `unnameable_types` and `rust_2018_idioms`; the rustdoc lints for broken and private links, bare
  URLs, HTML, backticks, redundant links and crate docs. They fire only under `cargo doc`.
- **Loosening.** `#[expect(clippy::indexing_slicing, reason = "…")]` on the smallest item. An
  expectation that no longer fires is itself a warning (`unfulfilled_lint_expectations`), so a
  fixed finding forces the expectation out in the same PR: the shrinking baseline of
  [ADR 0003](../decisions/0003-oxlint-oxfmt-knip.md) without a baseline file.
- **The compiler forbids lowering these; the scan lists the rest.** At both lint levels clippy
  runs with `-F` (forbid) for every lint rustc and Clippy deny by default on the stable channel
  and every lint the shape denies except those one module may expect (`unsafe_code` and the
  `disallowed_*` lists, `SHAPE_DENIED_EXPECTED`) (`FORBIDDEN_LINTS` in
  `src/toolchains/cargo-lints.ts`, which the fixture test compares with the pinned toolchain).
  The flags travel in `CARGO_ENCODED_RUSTFLAGS`, not after `--`: those arguments reach clippy as
  `CLIPPY_ARGS`, which a build script can replace for its crate. rustc then refuses any `allow`, `warn`
  or `expect` of one of them, and an `allow` of a group that holds one (E0453), however the
  attribute is spelled or built: `r#allow`, a macro's `$level(…)` or `$meta`, `cfg_attr`,
  `include!`. `unsafe_code` stays at `deny`, as the bindings need their `#[expect]`, and so do
  the `disallowed_*` lints, as `host.rs` reads the clock and `log.rs` writes to stderr. Two
  exceptions come from the code macros write into the crate, found on the kit's `wasm-app`
  template (checked with Rust 1.100.1 on 2026-12-18):
  - `clippy::useless_attribute` stays at `deny`, because serde's derives write
    `#[allow(clippy::useless_attribute)]`.
  - The `wasm32` step denies the Clippy lints of the set instead of forbidding them, because
    `wit_bindgen::generate!` writes `#[allow(clippy::all)]` into the bindings.

  The bindings compile for `wasm32` only. The host step still forbids those lints, but it
  does not see code that only `wasm32` compiles (`cfg_attr(target_arch = "wasm32", …)`, a
  `#[cfg]` item), so `loosened` makes any `allow`, `expect` or `warn` in the source of a
  forbidden Clippy lint, or of a group that holds one, a finding; only what a macro builds
  passes. rustc's lints stay forbidden in both steps. The
  `loosened` rule lists every `allow`, `expect` and `warn` attribute with its reason and what it
  weakens, and an attribute a macro builds as unread; it is a list for review, not the guard.
  Its findings are the loosenings the compiler cannot see: in `[workspace.lints]` a lint of the
  shape dropped or lowered, any `allow`, a deny-by-default lint or a group holding one below
  `deny`, a group below `deny` at priority 0 or more; and the configuration below.
- **Every crate is in the workspace, and builds as the shape builds.** The steps run with
  `--workspace`, so `loosened` reports a package that the root's `members` and the path
  dependencies of members do not reach, `exclude`, a `[workspace]` in any other `Cargo.toml`
  (such a crate builds outside the project, with its own lints) and a path dependency outside
  the project. `default-members` is fine: `--workspace` ignores it. A build script can set
  `CLIPPY_ARGS` or `CLIPPY_CONF_DIR` for its crate, so it is part of the closed set by content:
  a `build.rs` must equal the shape's copy (`shapes/rust-wasm/project/build.rs`, which the shape renders: the
  kit's `web/dist` embedder) apart from line endings, and a `package.build` naming another file is a
  finding. The copy passes every gate of the shape at `'error'` (a fixture test); its one
  `#![expect]` says that a build script speaks to cargo through `println!` and reads the
  environment cargo sets. A build script that mentions `rustc-env=CLIPPY` or `CLIPPY_ARGS` is a finding even
  as a copy. An artifact in `harness.config.ts` lies under `target/`, so its budget, validation
  and interface check read what the build wrote.
- **The configuration is a closed set the shape owns.** Anything outside it is a finding, not a
  pattern to recognise. The repo's own `.cargo/config.toml` (the project's, or one above it
  inside the repo) may set only `source.*` and what the shape's copy sets, so flags, an argfile,
  `[env]`, `[alias]`, another rustc or a wrapper and a runner are findings of `loosened`. A cargo
  config outside the repo (`~/.cargo`, `CARGO_HOME`, a directory above the repo) is the
  developer's machine, so beside `source.*` it may also set the key families below, as none of
  them changes what a lint reports; every other key in it stays a finding:

  | Keys | Why a lint cannot change |
  | --- | --- |
  | `net.*`, `http.*` | retries, proxies, TLS and timeouts of downloads; the crates are still pinned by `Cargo.lock` and checked by `cargo-deny` |
  | `registries.*`, `registry.*`, `credential-provider` | where a named registry is and how cargo logs in to it; the sources a build may use are `deny.toml`'s |
  | `term.*` | colours and progress output |
  | `cargo-new.*` | what `cargo new` writes, never run by `check` |
  | `install.*` | where `cargo install` puts binaries; the tools are pinned by version |
  | `build.jobs` | parallelism; the same code is compiled with the same flags |
  | `build.target-dir` | where the output lands; the artifact steps read the component from the target directory `cargo metadata` reports, so they follow it |
  | `profile.*.debug`, `profile.*.incremental` | debug info and incremental reuse; no lint reads them |

  In the environment, any of `RUSTFLAGS`, `RUSTDOCFLAGS`, `RUSTC`, `RUSTDOC`, `RUSTC_WRAPPER`,
  `RUSTC_WORKSPACE_WRAPPER`, `RUSTUP_TOOLCHAIN`, `CARGO_ENCODED_*`, `CARGO_BUILD_RUST*`,
  `CARGO_BUILD_TARGET`, `CARGO_ALIAS_*`, `CARGO_PROFILE_*`, `CARGO_UNSTABLE_*`,
  `CLIPPY_CONF_DIR`, `CLIPPY_ARGS` and `CARGO_TARGET_*_{RUSTFLAGS,RUNNER}` that is set is a
  finding. One exception: the rustc wrapper `sccache`, by its bare name found on `PATH`, which
  passes rustc's arguments through unchanged and only caches the result; it may be set as
  `RUSTC_WRAPPER` or `RUSTC_WORKSPACE_WRAPPER`, or as `build.rustc-wrapper` or
  `build.rustc-workspace-wrapper` in a config outside the repo. A path may name any script, so
  it stays a finding.
  `toolchain-config` reports a `.clippy.toml`, a `.rustfmt.toml`, a `rust-toolchain` without
  extension and any nested `clippy.toml` or `rustfmt.toml`, which the tools would read instead of
  or on top of the shape's copies; the member files below aside.
- **`unsafe`.** `deny`, not `forbid`: `wit_bindgen::generate!` emits `unsafe` code, and only the
  bindings module carries `#[expect(unsafe_code, reason = "wit-bindgen generated bindings")]`. A
  pure library crate may still add `#![forbid(unsafe_code)]`.
- **Logging.** A component's stderr is the host's log. One function writes to it, with an
  expectation for `print_stderr`; everything else calls that function.
- **Profiles.** `wasm32-wasip2` aborts on a panic anyway; `panic = "abort"` says so and keeps
  unwinding tables out. `opt-level = "s"` against `"z"` is measured per app against the size
  budget. `overflow-checks = true` makes an arithmetic overflow trap instead of wrapping silently,
  for a little size and speed.
- **Unused crates.** `unused_crate_dependencies` stays off: it fires per build target, so every
  integration test reports the library's dependencies. `cargo-machete` covers it, in its default
  text mode: `--with-metadata` may rewrite `Cargo.lock`. A false positive is named in
  `[package.metadata.cargo-machete] ignored`.

## clippy.toml and rustfmt.toml

[clippy.toml](../../shapes/rust-wasm/project/clippy.toml) lets a test unwrap, expect, panic,
index and print: a panic there is a failing test, and integration tests under `tests/` are built
with `cfg(test)`, so they need no `#![allow(clippy::indexing_slicing)]`.
`avoid-breaking-exported-api = false` lets Clippy suggest signature changes, since an app is not a
published crate. `doc-valid-idents` adds the platform's mixed-case names. The caps keep a
function reviewable in one read: 60 lines (`too_many_lines`), 5 arguments, nesting 4
(`excessive_nesting`), cognitive complexity 15, type complexity 200.

**The architecture's rules as lists.** `disallowed-methods`, `-types` and `-macros` carry the
rules that were prose, each entry with the reason Clippy prints:

| Disallowed | In | Reason |
| --- | --- | --- |
| `SystemTime::now`, `Instant::now` | every crate | time is an input: take it from the Host trait (`host.rs` expects it) |
| `env::var`, `var_os`, `vars`, `args`, `args_os` | every crate | config comes through kit `Config`, parsed once in `settings.rs` |
| `thread::spawn`, `thread::sleep`, `process::exit`, the type `process::Command` | every crate | a component has no threads or processes; no work after the response |
| `fs::File`, `TcpStream`, `TcpListener`, `UdpSocket` | every crate | I/O goes through the kit traits |
| `LazyLock`, `OnceLock`, `LazyCell`, `OnceCell` | every crate | nothing lives between requests |
| `print!`, `println!`, `eprint!`, `eprintln!`, `dbg!` | every crate | one log function (`log.rs` expects it) |
| `Rc`, `RefCell` | the component crate and `crates/kit` | kit traits are `Send + Sync`: `Arc` and `Mutex` (K2 spike) |
| `HashMap`, `HashSet` | `crates/domain`, `crates/api` | a stable order for golden fixtures, and no random seed import |

The lints are `deny` at both levels; the one module that may use an item says so with
`#[expect(clippy::disallowed_methods, reason = "…")]`, which `loosened` lists. A list is
crate-wide: tests are not exempt, and a module cannot be named.

- **One file per member.** Clippy reads the `clippy.toml` nearest to a crate's manifest and
  merges nothing (checked at 1.100.1: a `HashMap` in `crates/domain` fails, in `crates/kit`
  passes). So `crates/domain`, `crates/api` and `crates/kit` hold their own copy, which repeats
  the root's settings and adds its entries; the shape renders them with the crates.
  `toolchain-config` requires each
  when the project has that crate, as the shape has it, and reports any other nested
  `clippy.toml`. A crate without one (a `platform` or `chat` crate) takes the root's.
- **A product may add, never drop.** The three lists, like `deny.toml`'s `bans.deny`, are
  `extendable`: a product adds entries with their reasons; the shape's entries stay.
- **Not a list: no `serde_json::Value` or `json!` in `http/`.** A list cannot name a module,
  and the component crate's integration tests build their JSON with both (in the kit's portal,
  128 uses in 9 test files, against one in `src/`). The rule
  needs a check scoped to `src/http/**`, beside the planned `host-seam` rule.

[rustfmt.toml](../../shapes/rust-wasm/project/rustfmt.toml) uses stable options only: the
toolchain is stable, and unstable ones such as `group_imports` are ignored there with a warning.
The width stays at rustfmt's default of 100, the width of nearly all Rust an agent has read.

## File size

Clippy has no cap on a file's lines, so `check` has the rule `file-size`
([src/check/file-size.ts](../../src/check/file-size.ts)): a Rust file holds at most 600 lines, the
counterpart of Oxlint's `max-lines` 800 for TypeScript. Every line counts, blank and comment lines
too, except an inline `#[cfg(test)] mod name { … }` block, from its attribute to its closing
brace. Exempt are tests (below a `tests/` directory, `*_test.rs`, `*_tests.rs`, `test.rs`,
`tests.rs`, the last the usual file of a `#[cfg(test)] mod tests;`), test data (below `fixtures/`
or `testdata/`) and generated code (below `generated/` or `gen/`, or with `@generated` or
`DO NOT EDIT` in its first five lines, as rustfmt and wit-bindgen mark theirs). A repo sets
another limit in `harness.config.ts` (`fileSize: { rust: 400 }`); the rule follows `check.lint`
like a lint.

## Tests

[.config/nextest.toml](../../shapes/rust-wasm/project/.config/nextest.toml) requires the pinned
nextest, stops at the first failure locally, kills a test after ten seconds, never retries (a
flaky test is fixed, not retried), and writes JUnit in the `ci` profile.

```toml
[dev-dependencies]
insta = { version = "=1.49.0", default-features = false, features = ["json"] }
proptest = { version = "=1.12.0", default-features = false, features = ["std"] }
```

- `insta`: under `CI=true`, which `check` sets for tests, a changed snapshot fails and nothing is
  written. Snapshots live in `snapshots/` beside the test and are committed.
- `proptest`: the regression files (`proptest-regressions/`) are committed; `check` fixes the case
  count with `PROPTEST_CASES`. Without default features it drops its fork, timeout and regex
  strategies and most of its tree.
- Both run natively only and never reach the component.

## deny.toml

[The file](../../shapes/rust-wasm/project/deny.toml.tmpl) marks the product's own lists; the rest is
the harness's.

- **Advisories** come from a mirrored RustSec database (`db-urls`); a database older than seven
  days is red, an ignored advisory needs a reason, yanked crates are red.
- **Licences** are permissive only (Apache-2.0, with or without the LLVM exception, MIT,
  BSD-3-Clause, ISC, Unicode-3.0, Zlib); a product adds one with a pull request of its own.
- **Bans.** Two versions of one crate are red unless the product names the duplicate with a
  reason; wildcards are red. Fifteen named crates are banned with `wrappers`: the WASI runtime
  and bindings (`wstd`, `wasi`, `wasip2`, `wasip3`, `wit-bindgen`, `wit-bindgen-rt`,
  `wit-bindgen-rust-macro`) and the HTTP frame (`axum`, `axum-core`, `hyper`, `http-body`,
  `http-body-util`, `tower`, `tower-layer`, `tower-service`). Each may be a dependency of the
  component crate and of the crates that bring it in the component's own tree (`axum`,
  `getrandom`, `wstd` and the banned carriers), and of no other crate; checked with cargo-deny
  0.22.3, which fails `kit` depending on any of the fifteen. This is a list of named crates,
  not a closed set: a crate it does not name can still bring the same capability. The backstop
  is the WIT snapshot (below): what the component imports from the host is reviewed in the
  diff. The step allows `unused-wrapper`, as an app rarely has every carrier. A product adds the
  crates it never takes after these entries. `cargo deny` runs with `--workspace`: under a root
  package it otherwise checks only that package's graph, and a member nothing depends on would
  pass unseen. `[bans.build]` refuses executables and scripts in the crates that
  run at build time (build scripts and proc macros), and `allow-build-scripts` lists the crates
  whose build script may run. The shape ships it empty: an absent list allows every build script,
  an empty one none ([cargo-deny, `[bans.build]`](https://embarkstudios.github.io/cargo-deny/checks/bans/cfg.html)).
  With a curated list the entries are few and reviewed, and a new `build.rs` shows there first.
  The graph targets are the component, x86_64 and aarch64 Linux and aarch64 macOS.
- **Sources.** Source replacement keeps the crates.io id in `Cargo.lock` while every download
  goes to the mirror, so `allow-registry` names crates.io and everything else (another registry,
  any git source) is red. That the download really went to the mirror is the job of
  `.cargo/config.toml` and of the network, not of `cargo-deny`.

## The mirror

[.cargo/config.toml](../../shapes/rust-wasm/project/.cargo/config.toml) replaces crates.io with
the product's sparse mirror; the product names its index there.

- Cargo assumes a replacement source holds the same crates as the original; a mirror that holds
  only the curated versions makes every other version unresolvable, which is the point.
- `Cargo.lock` is committed; after `cargo fetch --locked`, `check` runs `--frozen`.
- The toolchain comes from a mirrored dist server (`RUSTUP_DIST_SERVER`), its channel manifest
  pinned by SHA-256; each tool binary from the mirror at its version and hash; the advisory
  database from a git mirror, refreshed daily.

## The component

- **Both targets.** The host module is compiled only for `wasm32`, so a native-only Clippy run
  never lints it.
- **WIT snapshot.** `wasm-tools component wit` prints the component's real imports and exports.
  Using `std::fs`, `println!` or a crate that does adds a `wasi:filesystem` or `wasi:cli` import
  the world never named; the committed snapshot shows it in review, as the manifest check shows a
  new grant.
- **Size budget.** The embedded frontend counts.
- **`wit-bindgen`** is pinned exactly (`=0.60.0` in the kit; upstream is at 0.64.1). Its version
  moves only with the host: a bump is a kit pull request with the smoke test green.
- **Tests in a host.** The app runs natively against the fakes in every `check`; the component
  runs under `wash dev` in the product's CI smoke test. `wasmtime serve` cannot stand in: it
  provides `wasi:http` but none of the host's own interfaces. An own wasmtime host with
  fake host interfaces comes only after a failure the fakes missed.
- **`no_std`** is not used: `wasm32-wasip2` has `std`, and the embedded frontend dominates the
  size. `wit-bindgen` with `async-spawn` builds under `no_std` with `alloc` if a budget ever
  needs it.

## The shape rust-native

[`shapes/rust-native/project/`](../../shapes/rust-native/project/) is a service compiled to a
native binary. The gates, tools, lints, caps and the start at `'warn'` are those above. What differs:

- **Steps** (`rustNativeSteps`): no `wasm32-wasip2` target and no `wasm-tools`. The `artifact` gate is
  the release build with its size budget; `interfaceSnapshot` on such an artifact is a finding.
- **Lists.** The binary crate may use threads, files and sockets. `crates/domain` and `crates/api` may
  not: their `clippy.toml` bans the functions and types of `std::fs`, the file methods of `Path`,
  sockets, subprocesses and threads. Config is read once in the binary crate and passed on.
- **Bans.** `deny.toml` bans the WASI crates outright. The HTTP frame, with `hyper-util`, `tower-http`
  and `reqwest`, may be a dependency of the binary crate only; the `wrappers` name the crates that
  carry each one in the trees of `axum`, `tower-http` and `reqwest`.

## Red first and mutation in Rust

- **Red.** A test against a missing function does not compile, so the stub returns a plain value
  (`Default::default()`, an empty list), never `todo!()`: its panic is not an assertion, and
  `todo` is linted. `loopfactory red` reads nextest's JUnit report and accepts a failure whose
  message is an assertion (`assertion failed`, ``assertion `left == right` failed``, an `insta`
  snapshot mismatch, a `proptest` failure with its minimal case).
- **Mutation.** `check` runs `cargo mutants --in-diff` with `--test-tool nextest` and
  `--cap-lints=true` (mutants that delete code would otherwise trip the lints); the shape has no
  `.cargo/mutants.toml`. The score is caught over caught plus
  missed, timeouts counted as caught, unviable mutants left out. Behaviour covered only by a doc
  test shows as missed under nextest: test it in a unit test.

## Speed

Rust has no counterpart to oxc for its linter: Clippy is a driver of `rustc` and needs its type
information, so linting costs a type check of the crate. The levers are the compiler's, decided
by the owner on 2026-12-18. Three defaults are owner-confirmed: `opt-level = 2` for
dependencies in the dev profile, mold for native Linux builds only, and sccache in CI but off
locally (read-only on agents' and developers' machines).

| Lever | What it buys | Decision |
|---|---|---|
| `cargo-nextest` | tests in parallel processes, fail-fast | in the shape |
| `cargo check` and [bacon](https://github.com/Canop/bacon) for the inner loop, Clippy in the gate | type checking without code generation, on every save; Clippy is a check plus lints | the default; bacon is a developer's tool from the mirror, not a `check` step |
| `cargo-machete` over `cargo-udeps` | a text scan instead of a nightly build | in the shape |
| `[profile.dev.package."*"] opt-level = 2` | dependencies optimised once, the app's own code at `opt-level` 0 and quick to rebuild; tests that lean on a dependency (parsing, hashing) run faster | in the shape. A shared read-only build cache must be built with the same profile, or every lookup misses |
| `debug = "line-tables-only"` in `[profile.dev]` | less debug info to write and link | in the shape |
| [mold](https://github.com/rui314/mold) | the fastest maintained linker for native Linux builds | on CI runners and remote dev VMs, set in the build image's environment as the linker, never through flags or a Cargo config, which `loosened` refuses: `CARGO_TARGET_<TRIPLE>_LINKER` names a wrapper script that runs `clang -fuse-ld=mold "$@"`; needs clang and a pinned, mirrored mold. `x86_64-unknown-linux-gnu` already defaults to `rust-lld` since Rust 1.90, so mold matters most on aarch64 Linux, which still links with the system linker |
| Linker on macOS | Apple's `ld` | the default, unchanged |
| Linker for `wasm32-wasip2` | links through `wasm-component-ld` on LLVM's `wasm-ld` | nothing to choose; a native linker gains nothing there |
| [sccache](https://github.com/mozilla/sccache) | a compile cache shared across machines | in CI and on build runners, which alone write it; agents' and developers' machines read it only (sccache's read-only mode for a shared bucket); off for local incremental dev builds. It caches dependencies, not the project's own `cdylib` or incremental crates |
| [cargo-hakari](https://github.com/guppy-rs/guppy/tree/main/tools/hakari) | one "workspace-hack" crate so dependencies build once with unified features | not a default; adopted when a workspace grows past about 5 crates, or when the same dependency is seen building twice with different features |
| [wild](https://github.com/davidlattimore/wild) | a faster linker still | not adopted: experimental; Linux only |
| Cranelift backend, parallel frontend | faster dev code generation, a parallel `rustc` frontend | not adopted: both need nightly `-Z` flags, and the toolchain is pinned to stable for reproducibility and the supply chain; Cranelift has no `wasm32` target. Re-checked when either reaches stable |

What remains is a warm `target/`: each working copy keeps its own, and a shared read-only build
cache fills it for a cold start. No speed figure here is measured; step 22's spike times the
template with and without each lever.

## Sources

Read on 2026-12-18.

- Cargo: [the `[lints]` table](https://doc.rust-lang.org/cargo/reference/manifest.html#the-lints-section),
  [source replacement](https://doc.rust-lang.org/cargo/reference/source-replacement.html).
- Clippy: [lint configuration](https://doc.rust-lang.org/clippy/lint_configuration.html),
  [lint groups](https://doc.rust-lang.org/clippy/lints.html).
- [rustdoc lints](https://doc.rust-lang.org/rustdoc/lints.html);
  [Rust API guidelines](https://rust-lang.github.io/api-guidelines/checklist.html): every public
  type implements `Debug` (C-DEBUG), crate docs with examples (C-CRATE-DOC, C-EXAMPLE).
- Lint sets of large projects: [Bevy's `Cargo.toml`](https://github.com/bevyengine/bevy/blob/main/Cargo.toml),
  [Embark's shared lints](https://github.com/EmbarkStudios/rust-ecosystem/blob/main/lints.toml).
- [nextest configuration](https://nexte.st/docs/configuration/);
  [cargo-mutants: nextest, strict lints, `--in-diff`](https://github.com/sourcefrog/cargo-mutants/tree/main/book/src);
  [cargo-llvm-cov](https://github.com/taiki-e/cargo-llvm-cov).
- [cargo-deny checks](https://embarkstudios.github.io/cargo-deny/checks/index.html);
  [cargo-machete](https://github.com/bnjbvr/cargo-machete);
  [cargo-vet](https://mozilla.github.io/cargo-vet/).
- Bytecode Alliance: [wit-bindgen releases](https://github.com/bytecodealliance/wit-bindgen/releases),
  [wasm-tools](https://github.com/bytecodealliance/wasm-tools),
  [WASI P3 and `wasmtime serve`](https://wasi.dev/releases/wasi-p3).
- [wasmCloud releases](https://github.com/wasmCloud/wasmCloud/releases) (2.14.0 of 2026-12-16).
- Speed: [rust-lld default on x86_64 Linux in 1.90](https://blog.rust-lang.org/2025/09/18/Rust-1.90.0/),
  [sccache read-only mode](https://github.com/mozilla/sccache/blob/main/docs/S3.md),
  [Cranelift backend](https://github.com/rust-lang/rustc_codegen_cranelift),
  [Cargo profiles](https://doc.rust-lang.org/cargo/reference/profiles.html#overrides); bacon
  3.27.0, mold 3.0.0, wild 0.11.0, sccache 0.21.0.

## Unverified

To settle in step 22's spike, before anything is wired:

- that `wit_bindgen::generate!` output triggers `unsafe_code`, and whether `allow_attributes`
  (now `deny`, so a hit fails the build) and `pedantic` fire on the generated module;
- that `wasm-tools validate` 1.264.0 accepts a WASI P3 component with async exports without
  `--features`;
- that `Cargo.lock` keeps the crates.io source id under source replacement to a sparse mirror,
  so the `[sources]` section passes;
- `insta`'s and `proptest`'s feature names at the pinned versions, and that `insta` reads `CI`;
- the lint set on a real app: measured on the kit's two templates (H5's pull request lists the
  findings per lint), not yet adopted there;
- that Claude Code sets `CLAUDECODE=1` in every shell an agent runs `check` from;
- that aarch64 Linux still links with the system linker on Rust 1.100.1, and the gain of mold
  and of `opt-level = 2` for dependencies on the template (no figure is measured);
- the time budgets of the [contract](quality-contract.md#the-local-loop-and-ci).

Up: [guides](index.md).
