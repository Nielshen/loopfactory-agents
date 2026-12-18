---
type: plan
title: "Step 22: check runs the toolchain modules"
---

# Step 22: check runs the toolchain modules

Accepted with [ADR 0013](../../decisions/0013-language-quality-contract.md) (owner, 2026-12-18). Already in the repo:
the interface (`src/toolchains/toolchain.ts`), the Rust module (`src/toolchains/cargo.ts`), the
registry (`src/toolchains/index.ts`) and the shape `rust-wasm`.

**Part 1 is built** (2026-12-18), except where marked *open* below: the runner
(`src/toolchains/runner.ts`), the rules `toolchain-config` and `loosened` for Rust, `--ci`,
`--offline` and the part `artifact`, and a project's `artifacts` in `harness.config.ts`
(`project(name, shape, { artifacts })`). The fixture (`src/toolchains/rust-wasm.test.ts`) renders
the shape, adds `src/toolchains/fixtures/rust-wasm/`, and covers the done-when list below except
the tool pins. Measured on an Apple M-series laptop under load, Rust 1.100.1: the rendered project
checks in 1.7 s cold (empty `target/`), 0.8 s warm, of which `cargo deny` (never cached) is most.

## Part 1: Rust in `check`

- **Spike first** (*open*): the Rust guide's [unverified](../../guides/rust.md#unverified) points, on a
  copy of the kit's `wasm-app` template; the result goes to `docs/spikes/` and can reopen single
  points of the ADR.
- **Runner:** for each project (`projects` of `harness.config.ts`, else the root),
  `toolchainsAt(path)` gives its toolchains; `check` runs their `steps()` with
  `{ path, offline, ci, lint, artifacts, diff }`, where `lint` is
  `effectiveLint(check.lint, env)`: the repo's level, `error` in an agent's session. The
  harness's eval runs set `LOOPFACTORY_AGENT=1`; the runner images must (*open*, platform side).
  CI uses `error` for a pull request an agent wrote: the plan job decides once over all its
  commits (a `Claude-Session` trailer; the agent label is *open*) and passes
  `LOOPFACTORY_AGENT_PR` on; a run that cannot see every commit uses `error`. So CI in a
  `warn` repo catches an agent's warnings too; a merge queue's group counts as a pull request.
  A step runs in its own process group, killed whole after `timeoutMs` (30 minutes by default). A passing
  step with `showOutput` prints its output, so a `warn` repo sees its findings. Gates map to the existing parts, so `--only` and the
  CI jobs stay: `format`, `lint`, `build` to `types`, `test` and `docs` to `tests`; `unused`,
  `advisories`, `licences` and `sources` run as rules; `artifact` is a new part; `coverage` and
  `mutation` run only with `--ci` or on request. A project whose toolchain misses a required gate
  (`missingGates`) is red.
- **Lanes:** steps of one lane run one after another, lanes and lane-less steps side by side and
  beside the other languages' tools.
- **Snapshots and budgets:** a step's `stdoutEquals` is compared with the committed file;
  `sizeBudget` is checked after a pass and the size printed with its change.
- **Rules:** `toolchain-config` (each module's `configs` match what the project's shape renders,
  outside the product's marked lists; a product may be stricter; a file of the module's `strays`,
  such as `.clippy.toml` or a nested `rustfmt.toml`, is a finding). Lowering a lint by attribute
  is the compiler's to refuse: clippy runs with `-F` for every deny-by-default lint and every
  lint the shape denies but `unsafe_code`, through `CARGO_ENCODED_RUSTFLAGS`, so any `allow`,
  `warn` or `expect` of them fails (E0453), however it is spelled or built, and a build script
  cannot replace the flags. The steps that build take `--workspace`. The `loosened` rule lists every Rust `#[expect]`,
  `#[warn]` and `#[allow]` with its reason and what it weakens, as a list for review; its
  findings are what the compiler cannot see: a lint lowered in `Cargo.toml`'s `[lints]`, a cargo
  config key outside `source.*` and the shape's (outside the repo also outside the families that
  cannot change a lint), a set variable of the `RUSTFLAGS` family (`sccache` as the rustc
  wrapper aside), a build script other than the shape's copy, and a package outside the root
  workspace, `exclude`, a second `[workspace]` or a path dependency outside the project
  (docs/guides/rust.md);
  `toolchain-config` also reports an artifact outside `target/`. The Rust toolchain configuration is a closed set the
  shape owns; anything outside it is a finding, not a pattern to recognise.
- **Tool pins** (*open*): each module's `tools` with their SHA-256 per platform, read from
  `LOOPFACTORY_TOOLS` or `PATH`; another version is a finding, as for `gitleaks`.
  `CONTRIBUTING.md` and `setup` say how to fetch them from the mirror.
- **Cache:** a step with `cacheable` is keyed on the files git sees plus `stepKey` (its command
  and environment), so rustdoc's `RUSTDOCFLAGS` and clippy's `-D warnings` keep the two lint
  levels apart, plus the module's `keyInputs`: for cargo the inherited `CARGO*`/`RUST*`/`CLIPPY*`
  variables, the output of `rustc -Vv`, `cargo -V`, `cargo clippy -V`, `rustfmt` and `rustdoc`
  and the pinned tools' version commands (so whatever selects the toolchain counts), and the
  cargo config files above the project and in `CARGO_HOME` and the `clippy.toml`/`rustfmt.toml`
  (dotted too) the tools find above it; `deny` is not cacheable.
- **`--changed`:** a changed file matching a project's `affects` runs that project's steps; the
  whole Cargo workspace, as incremental builds make that cheap.
- **`red` and `mutate`** (*open*): a runner per toolchain. Rust: nextest's JUnit report, assertion failures
  only; `cargo mutants --in-diff` for the targets of `mutation.targets`, scored as for TypeScript.
- **Done when:** a fixture repo rendered from `rust-wasm` is green; one finding per gate turns it
  red (a format diff, an `unwrap`, a failing test, a doc warning, a bare `#[allow]` over a `correctness` lint at `warn`, an unused crate, a git
  dependency, a GPL crate, a changed import in the WIT snapshot, a component over budget); a
  second `check` on unchanged files runs no cacheable step; offline with the crates fetched, it is
  green.
- **Test:** `bun test` with the fixture; the Rust toolchain and tools as pinned, in CI (*open*:
  CI installs no Rust yet, so the fixture runs where they are installed and is skipped
  elsewhere, unless `LOOPFACTORY_RUST=1` demands it).

## Part 2: Bun behind the same interface

`src/toolchains/bun.ts` takes over what `check.ts`, `affected.ts` and `src/check/knip.ts` know
about TypeScript, one move per PR, each behaviour-preserving with the existing tests green:

1. **Data:** `markers` (`package.json`), `affects` (today's `MODULE_FILE` and `ROOT_CONFIG` of
   `affected.ts`), `configs` (the oxlint, oxfmt and knip configs), `tools` (pinned in
   `package.json`, hashes from `bun.lock`).
2. **Steps:** oxfmt (`format`), Oxlint with tsgolint (`lint`), `tsc --noEmit` (`build`),
   `bun test` (`test`), knip (`unused`). `runTools` in `check.ts` becomes the runner of Part 1.
3. **Strictness for TypeScript:** at `warn`, `lintConfig` lowers every rule outside Oxlint's
   `correctness` category to `warn` and `check` runs Oxlint without `--deny-warnings`; at
   `error` nothing changes. The shape `bun-web` stays at `error`.
4. **Interface additions Bun needs:** test shards, parallel runs and the timings file
   (`ProjectContext.shard`), the import-graph test selection of `check --changed` (an optional
   `selectTests(changed)`), and the lint baseline of an existing repo (an optional
   `baseline()`); each stays inside `bun.ts`.
5. **The missing gates:** `advisories` (`bun audit`, against a mirrored advisory source),
   `licences` and `sources` (the registry and resolved URLs in `bun.lock`) do not exist for
   TypeScript today. Until they do, `bun.ts` declares them as known gaps, which `check` prints as
   notices instead of failing; each gap closes with its own PR.
6. **Last:** `check.ts` and `affected.ts` no longer import a TypeScript tool by name.

- **Per project, later:** `check.lint` is one level for the repo; a new repo takes the strictest
  of its shapes. A level per project waits for a repo that mixes ours and a customer's.

- **Reads:** [section 4](../coding-standards.md), [section 5](../inheritance.md),
  [step 2a](step-02a-check.md), [step 13](step-13-quality-tools.md).

Up: [build plan](index.md).
