---
type: guide
title: Rust in a loopfactory product (proposed)
description: The proposed configs, tools and commands of the Rust quality foundation, first for wasm32-wasip2 components on wasmCloud 2.14.0, and how they run offline from a mirror.
---

# Rust in a loopfactory product (proposed)

**Proposed.** Nothing here is built or run yet. The decision and its costs are
[ADR 0013](../decisions/0013-rust-quality-foundation.md); how `check` will run these tools is
[step 22](../plan/build/step-22-rust-check.md). Versions were read from each project's releases
on 2026-12-18.

The first target is an app written in Rust and compiled to a `wasm32-wasip2` component for
wasmCloud 2.14.0, as in the kit's `wasm-app` template: the routes on plain types, tested
natively against in-memory fakes; one `host` module, compiled for `wasm32` only, the sole place
that sees the WIT bindings.

## The tools

| Tool | Version | Job | Ships as |
|---|---|---|---|
| Rust toolchain with `rustfmt` and `clippy` | 1.100.1 | compile, format, lint, doc tests | dist manifest pinned by SHA-256 |
| `cargo-nextest` | 0.9.154 | tests, JUnit report | release archive with `.sha256` |
| `cargo-deny` | 0.22.3 | advisories, licences, bans, sources | release archive with `.sha256` |
| `cargo-machete` | 0.10.1 | unused crates | release archive with `.sha256` |
| `wasm-tools` | 1.264.0 | validate the component, print its WIT | release archive, no checksum file |
| `cargo-mutants` | 27.1.0 | mutation testing | archive for x86_64 only; built from source for Apple silicon |
| `cargo-llvm-cov` | 0.9.4 | coverage, with the toolchain's `llvm-tools` | release archive, no checksum file |
| `wash` | 2.14.0 | the product's smoke test under `wash dev` | release binary, as in the kit's CI |

Where a project publishes no checksum, the hash is taken once when the archive enters the
mirror and pinned from then on. `insta` 1.49.0 and `proptest` 1.12.0 are dev-dependencies, not
tools; `cargo-insta` is not needed, as a snapshot is accepted with `INSTA_UPDATE=always` and
reviewed in the git diff.

## rust-toolchain.toml

An exact channel, the component target, nothing else. The MSRV is this channel: `rust-version`
in `Cargo.toml` names its minor version, and `clippy` reads it from there.

```toml
[toolchain]
channel = "1.100.1"
components = ["clippy", "rustfmt"]
targets = ["wasm32-wasip2"]
profile = "minimal"
```

The coverage job adds `llvm-tools` for its run. rustup checks each component against the channel
manifest, so CI pins that manifest's SHA-256 and compares the hashes rustup used with it, as the
kit's workflow already does.

## Cargo.toml: lints and profiles

Lints are `warn` in the file, so the red phase of a test still compiles and `cargo-mutants` can
build its mutants; `check` runs with `-D warnings`, so every warning is red at the gate. Only the
two `unsafe` lints are `deny` in every build.

```toml
[workspace.lints.rust]
unsafe_code = "deny"
unsafe_op_in_unsafe_fn = "deny"
missing_docs = "warn"
missing_debug_implementations = "warn"
unreachable_pub = "warn"
unused_qualifications = "warn"
let_underscore_drop = "warn"
trivial_casts = "warn"
trivial_numeric_casts = "warn"
rust_2018_idioms = { level = "warn", priority = -1 }

[workspace.lints.clippy]
all = { level = "warn", priority = -1 }
pedantic = { level = "warn", priority = -1 }
# pedantic lints that cost more than they find in an app
must_use_candidate = "allow"
missing_errors_doc = "allow"
# restriction picks: no panic path in a component
unwrap_used = "warn"
expect_used = "warn"
panic = "warn"
todo = "warn"
unimplemented = "warn"
unreachable = "warn"
indexing_slicing = "warn"
string_slice = "warn"
# output goes through the one logging function
dbg_macro = "warn"
print_stdout = "warn"
print_stderr = "warn"
# loosening only by #[expect(lint, reason = "...")]
allow_attributes = "warn"
allow_attributes_without_reason = "warn"
# a new enum variant must reach every match
wildcard_enum_match_arm = "warn"

[workspace.lints.rustdoc]
broken_intra_doc_links = "warn"
private_intra_doc_links = "warn"
bare_urls = "warn"
invalid_html_tags = "warn"
unescaped_backticks = "warn"
redundant_explicit_links = "warn"
missing_crate_level_docs = "warn"

[lints]
workspace = true

[profile.release]
opt-level = "s"
lto = true
codegen-units = 1
strip = true
panic = "abort"
overflow-checks = true
```

- **Groups.** `all` (correctness, suspicious, style, complexity, perf) and `pedantic` as groups,
  with `priority = -1` so a single lint overrides its group. `nursery` is off: its lints have
  known false positives. `restriction` is never a group (Clippy itself warns against it), only the
  picks above: the five the kit's template already denies, the other panic paths, output, the
  expectation rule and exhaustive matches. `cargo` is off; its lints target published crates.
- **Loosening.** `#[expect(clippy::indexing_slicing, reason = "…")]` on the smallest item. An
  expectation that no longer fires warns (`unfulfilled_lint_expectations`), so a fixed finding
  forces the expectation out in the same PR: the shrinking baseline of
  [ADR 0003](../decisions/0003-oxlint-oxfmt-knip.md) without a baseline file.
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
  integration test reports the library's dependencies. `cargo-machete` covers it.

## clippy.toml

```toml
allow-unwrap-in-tests = true
allow-expect-in-tests = true
allow-panic-in-tests = true
allow-indexing-slicing-in-tests = true
allow-print-in-tests = true
avoid-breaking-exported-api = false
doc-valid-idents = ["wasmCloud", "WebAssembly", "JetStream", "OpenAPI", ".."]
```

A test may unwrap and index: a panic there is a failing test. Integration tests under `tests/` are
built with `cfg(test)`, so they need no `#![allow(clippy::indexing_slicing)]`.
`avoid-breaking-exported-api = false` lets Clippy suggest signature changes, since an app is not a
published crate. `msrv` comes from `rust-version`. `disallowed-methods` and `disallowed-types`
start empty; a product adds an entry after a real failure, with a `reason`.

## rustfmt.toml

Stable options only: the toolchain is stable, and unstable options such as `group_imports` and
`imports_granularity` are ignored there with a warning. The width stays at rustfmt's default of
100, the width of nearly all Rust an agent has read.

```toml
style_edition = "2024"
newline_style = "Unix"
use_field_init_shorthand = true
use_try_shorthand = true
```

## .config/nextest.toml

```toml
nextest-version = { required = "0.9.154" }

[profile.default]
fail-fast = true
slow-timeout = { period = "5s", terminate-after = 2 }
retries = 0

[profile.ci]
fail-fast = false

[profile.ci.junit]
path = "junit.xml"
```

- `retries = 0`: a flaky test is fixed, not retried.
- A test that runs ten seconds is killed, as `bun test` stops a test after five.
- nextest does not run doc tests; `check` runs `cargo test --doc` beside it.
- `insta`: under `CI=true`, which `check` sets for tests, a changed snapshot fails and nothing is
  written. Snapshots live in `snapshots/` beside the test and are committed.
- `proptest`: the regression files (`proptest-regressions/`) are committed; `check` fixes the case
  count with `PROPTEST_CASES` so a run takes the same time each time.

```toml
[dev-dependencies]
insta = { version = "=1.49.0", default-features = false, features = ["json"] }
proptest = { version = "=1.12.0", default-features = false, features = ["std"] }
```

Both run natively only and never reach the component; without default features `proptest` drops
its fork, timeout and regex strategies and most of its tree.

## deny.toml

The product names its own lists where marked; the rest is the harness's.

```toml
[graph]
targets = ["wasm32-wasip2", "x86_64-unknown-linux-gnu", "aarch64-apple-darwin"]

[advisories]
db-urls = ["https://git.mirror.example/rustsec/advisory-db"]
yanked = "deny"
unmaintained = "workspace"
unsound = "all"
maximum-db-staleness = "P7D"
ignore = []  # { id = "RUSTSEC-…", reason = "…" }

[licenses]
allow = [
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "MIT",
  "BSD-3-Clause",
  "ISC",
  "Unicode-3.0",
  "Zlib",
]
confidence-threshold = 0.93
unused-allowed-license = "allow"
private = { ignore = true }

[bans]
multiple-versions = "deny"
wildcards = "deny"
allow-wildcard-paths = false
deny = []  # product: crates it never takes, { crate = "…", reason = "…" }
skip = []  # product: accepted duplicates, { crate = "name@version", reason = "…" }

[bans.build]
executables = "deny"
interpreted = "deny"
# product: the crates whose build script or proc macro may run
# allow-build-scripts = [{ crate = "proc-macro2" }, …]

[sources]
unknown-registry = "deny"
unknown-git = "deny"
allow-registry = ["https://github.com/rust-lang/crates.io-index"]
allow-git = []
```

- **Advisories** come from a mirrored RustSec database; `check` passes `--disable-fetch` when it
  runs offline, and a database older than seven days is red. An ignored advisory needs a reason.
- **Licences** are permissive only; a product adds a licence with a pull request of its own.
  `unused-allowed-license` is off because one list serves every product.
- **Bans.** Two versions of one crate are red unless the product names the duplicate with a
  reason. `[bans.build]` lists the crates allowed to run code at build time: with a curated list
  this is short and reviewed, and it is where a new `build.rs` first shows.
- **Sources.** Source replacement keeps the crates.io id in `Cargo.lock` while every download
  goes to the mirror, so `allow-registry` names crates.io and everything else (another registry,
  any git source) is red. That the download really went to the mirror is the job of
  `.cargo/config.toml` and of the network, not of `cargo-deny`.

## .cargo/config.toml and the offline loop

```toml
[source.crates-io]
replace-with = "mirror"

[source.mirror]
registry = "sparse+https://crates.mirror.example/index/"
```

- Cargo assumes a replacement source holds the same crates as the original; a mirror that holds
  only the curated versions makes every other version unresolvable, which is the point.
- `Cargo.lock` is committed and every cargo call passes `--locked`; after `cargo fetch --locked`,
  `check` adds `--offline` (together `--frozen`), so nothing reaches the network during a check.
- The toolchain comes from a mirrored dist server (`RUSTUP_DIST_SERVER`), its channel manifest
  pinned by SHA-256.
- Each tool binary in the table above sits in the mirror at its version; the harness pins version
  and SHA-256 per platform as it pins `gitleaks`, and `check` refuses any other version.
  `cargo-mutants`, which ships no archive for Apple silicon, is built once from source there with
  `cargo install --locked` through the crate mirror, and the result is hashed and mirrored.
- The advisory database is a git mirror, refreshed daily.

## The component

- **Both targets.** `clippy` runs for the host target and for `wasm32-wasip2`: the host module is
  compiled only for `wasm32`, so a native-only run never lints it.
- **Validate.** `wasm-tools validate` on the release component.
- **WIT snapshot.** `wasm-tools component wit` prints the component's real imports and exports.
  Its output is committed (for example `wit/component.snapshot.wit`); a difference is red. Using
  `std::fs`, `println!` or a crate that does adds a `wasi:filesystem` or `wasi:cli` import the
  world never named; the snapshot shows it in review, as the manifest check shows a new grant.
- **Size budget.** The release component's size against a budget in `harness.config.ts`; `check`
  prints the size and the change. The embedded frontend counts.
- **`wit-bindgen`** is pinned exactly (`=0.60.0` in the kit; upstream is at 0.64.1). Its version
  moves only with the host: a bump is a kit pull request with the smoke test green.
- **Tests.** The app runs natively against the fakes in every `check`. The component runs under
  `wash dev` against a local NATS in the product's CI smoke test. `wasmtime serve` cannot stand in:
  it provides `wasi:http` but not `wasmcloud:nats`. An own wasmtime host with fake host interfaces
  comes only after a failure the fakes missed.
- **`no_std`** is not used: `wasm32-wasip2` has `std`, and the embedded frontend dominates the
  size. `wit-bindgen` with `async-spawn` builds under `no_std` with `alloc` if a budget ever
  needs it.

## Red first and mutation

- **Red.** A new test must fail on an assertion before the code exists. In Rust a test against a
  missing function does not compile, so the stub returns a plain value (`Default::default()`, an
  empty list), never `todo!()`: a `todo!()` panic is not an assertion, and `todo` is linted.
  `loopfactory red` reads nextest's JUnit report and accepts a failure whose message is an
  assertion (`assertion failed`, ``assertion `left == right` failed``, an `insta` snapshot
  mismatch, a `proptest` failure with its minimal case).
- **Mutation.** `cargo mutants --in-diff` on the PR's diff, with `test_tool = "nextest"` and
  `cap_lints = true` in `.cargo/mutants.toml` (mutants that delete code would otherwise trip the
  lints). The score is caught over caught plus missed, timeouts counted as caught, unviable
  mutants left out; the minimum per file comes from `mutation.targets` in `harness.config.ts`, as
  for TypeScript. Doc tests do not run under nextest, so behaviour covered only by a doc test
  shows as missed: test it in a unit test. A full run is weekly, not per PR.
- **Coverage.** `cargo llvm-cov nextest` shows an agent the lines no test reaches. No global
  threshold: the mutation score per file is the gate.

## Local loop and CI

| Run | Steps | Budget, warm, template-sized app |
|---|---|---|
| `check --changed` while working | fmt, clippy for both targets, nextest, doc tests, machete, deny with `--disable-fetch` | under 60 s |
| `check` before a PR, and CI | the above, `cargo doc` with `-D warnings`, the release component, validate, WIT snapshot, size budget | under 5 min |
| CI on a PR | `check`, mutation on the diff, coverage report, smoke test under `wash dev` | under 15 min |
| Weekly | full mutation run; advisories against a fresh database | no limit |

A cold build without the prebuilt dependency cache adds several minutes. The budgets are
targets to measure in step 22, not measurements.

## Sources

Read on 2026-12-18.

- Cargo: [the `[lints]` table](https://doc.rust-lang.org/cargo/reference/manifest.html#the-lints-section),
  [source replacement](https://doc.rust-lang.org/cargo/reference/source-replacement.html).
- Clippy: [lint configuration](https://doc.rust-lang.org/clippy/lint_configuration.html),
  [lint groups](https://doc.rust-lang.org/clippy/lints.html).
- [rustdoc lints](https://doc.rust-lang.org/rustdoc/lints.html);
  [Rust API guidelines](https://rust-lang.github.io/api-guidelines/checklist.html): every public
  type implements `Debug` (C-DEBUG, `missing_debug_implementations`), crate docs with examples
  (C-CRATE-DOC, C-EXAMPLE, `missing_docs` and doc tests).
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

## Unverified

To settle in step 22's spike, before anything is wired:

- that `wit_bindgen::generate!` output triggers `unsafe_code`, and whether `allow_attributes`
  and `pedantic` fire on the generated module;
- that `wasm-tools validate` 1.264.0 accepts a WASI P3 component with async exports without
  `--features`;
- that `Cargo.lock` keeps the crates.io source id under source replacement to a sparse mirror,
  so the `[sources]` section above passes;
- `insta`'s and `proptest`'s feature names at the pinned versions, and that `insta` reads `CI`;
- the time budgets above.

Up: [guides](index.md).
