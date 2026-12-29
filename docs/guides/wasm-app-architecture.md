---
type: guide
title: Layout and rules of the rust-wasm shape (retired)
description: The core rules, the layout and the two toolchains of the rust-wasm shape, which the rules crate-layers, host-seam and manifest-names check. Retired, no new app starts from it.
---

# Layout and rules of the rust-wasm shape (retired)

**Retired on 2026-12-19** with [ADR 0014](../decisions/0014-wasm-app-architecture.md): start no new
app from it. This page holds only what the code of the shape and its rules still points to. The
rest (networking, state, tests, logs, budgets, upgrades, sources) is in the git history of this
file.

## Core rules

1. **One seam to the host.** App and kit code reach the host only through `wasi:*` interfaces
   and the kit traits (`kit::http`, `kit::db`, `kit::kv`, `kit::bus`, config). Everything
   host-specific, every `wasmcloud:*` import and every type of a host plugin, lives in one
   adapter module per component, `src/host.rs`. No other module imports host-specific bindings,
   and no binding type appears in a signature outside it. _Why:_ the component can move to
   another host, such as Spin or a plain Wasmtime host, by replacing `host.rs`, without
   rewriting the app; and a host upgrade changes one file.
   _Enforced by the `check` rule `host-seam`_ ([src/check/host-seam.ts](../../src/check/host-seam.ts)):
   it searches every production `.rs` file of each app (`app.toml` beside `Cargo.toml`) and of
   every crate the app reaches through path dependencies, the kit included, except the app's
   `src/host.rs`, comments and test code aside. It fails on `wasmcloud::`, on a `wasmcloud:`
   interface name, on `wit_bindgen` and on `generate!`, and when `wit/world.wit` imports a
   package that is neither `wasi:` nor one of the platform's host interfaces. A binding under
   another name (`wasmcloud_component::`, a renamed `generate`, `include!` of a file that is not
   `.rs`) is not seen; the component's committed import snapshot is the backstop.
2. **Only the [curated list](https://github.com/Nielshen/loopfactory-kit/blob/main/curated/README.md).**
   _Why:_ every dependency is code that runs with the build's rights (build scripts, procedural
   macros) and that someone must answer for.
3. **Stateless per request.** The host may create a fresh instance for every request. Keep
   nothing in memory between requests: no cache in a `static`, no counter, no session map.
   State lives in key-value or Postgres.
4. **Platform data comes from platform capabilities over NATS,** never from a cluster API, a
   metrics store or another service's database. The component holds no platform credential and
   no user token.
5. **One origin.** The component serves the UI and a backend-for-frontend under `/api/v1`. The
   browser talks to nothing else. No CORS.
6. **Rust owns the API types.** TypeScript types are generated from them and committed; a check
   fails when they drift.
7. **No request outlives the host's response timeout** (15 to 30 seconds). No server-sent
   events, no WebSocket, no long poll from the component. The browser polls; realtime comes
   later from the browser to NATS over WebSocket.
8. **No work after the response.** Background work is a JetStream consumer or a platform job,
   and every handler is idempotent.
9. **Errors carry a code, logs carry the detail.** A client never sees host, upstream or
   database text; a log line never holds a secret.
10. **Every name the app uses is in `app.toml`.** Subjects, buckets, streams, outgoing hosts and
    platform capabilities are denied unless named there, and the `check` rule `manifest-names`
    ([src/check/manifest-names.ts](../../src/check/manifest-names.ts)) compares the constants in
    the code with the manifest, both ways.

## Reference layout

A product repo is a Bun workspace with a Cargo workspace inside it. One app per `apps/<name>`.

```text
<repo>/
  package.json              Bun workspace: apps/*/web, packages/*
  bun.lock
  Cargo.toml                Cargo workspace: apps/*, apps/*/crates/*, crates/*
  Cargo.lock                one lockfile for every app
  rust-toolchain.toml
  crates/
    kit/                    the kit traits, plain HTTP types and fakes (a copy, until the kit
                            ships as crates)
  packages/                 shared TypeScript: tokens, thin clients
  apps/
    <name>/
      app.toml              what the app asks the platform for
      Cargo.toml            the component crate (cdylib and rlib)
      build.rs              embeds web/dist; standard library only
      .wash/config.yaml     the build, and local grants for `wash dev`
      wit/
        world.wit           the imports and the one export
        deps/               vendored WIT, unchanged
      src/
        lib.rs
        host.rs             the only module with host bindings (wasm32 only)
        http/               router, extractors, error mapping, static files, security headers
        platform/           one client per platform capability, on kit::bus
        settings.rs         typed config
      crates/
        domain/             pure rules and types: no I/O, no kit, no axum
        api/                request and response types: serde, garde, ts-rs
      fixtures/
        api/v1/             golden JSON, read by the Rust and the TypeScript tests
      tests/                routes against the kit fakes, native
      test/smoke.sh         the component under `wash dev` with fake capabilities
      web/
        package.json
        src/
          api/gen/          generated from crates/api, committed, never edited
          api/client.ts     the one fetch client
          api/guards.ts     hand-written runtime guards
```

- **One Cargo workspace per repo.** Pins live once in `[workspace.dependencies]`, lints in
  `[workspace.lints]`, and every app shares one `target/`. The kit's template is its own
  workspace so that it can be copied alone; drop its `[workspace]` table when it becomes
  `apps/<name>`.
- **Dependencies point inward.** `domain` depends on nothing of the app. `api` depends on
  `domain` at most. The component crate depends on both and on `kit`. Only the component crate
  has `wit-bindgen`, and only for `wasm32`. _Why crates and not modules:_ Cargo then refuses an
  import that breaks the direction, and a pure crate can later move behind a platform
  capability unchanged. The `check` rule `crate-layers`
  ([src/check/crate-layers.ts](../../src/check/crate-layers.ts)) holds each crate to its row of
  `rust.layers` in `harness.config.ts`, and a pure crate to `#![forbid(unsafe_code)]`.
- **Shared code moves up only when a second app needs it:** Rust to `crates/`, TypeScript to
  `packages/`. Do not start there.
- **`app.toml` sits beside the code it describes.** It is the app's whole request to the
  platform: public host names, key-value buckets, streams, the apps it calls, outgoing hosts,
  platform capabilities. The platform renders grants from it; the code never holds an address
  or a credential.

### Two toolchains in one project

A wasm app with a frontend is **one project with two toolchains**: a Cargo project at
`apps/<name>` that hosts a nested Bun project in `apps/<name>/web`. It is one deployable, built
in a fixed order (the frontend first, because `build.rs` embeds `web/dist`), so it is one shape,
not two projects side by side and not two repos. A repo that holds such apps has both
toolchains at its root: the Bun workspace and the Cargo workspace above.

How the harness carries it (`src/shape.ts`, `shapes/rust-wasm/`):

- **The shape names both toolchains**, `cargo` and `bun`, and renders both parts: the Cargo
  workspace at the project root and the frontend under `web/` (`shapes/rust-wasm/web/`).
  - The workspace is the component crate plus `crates/domain`, `crates/api` and `crates/kit`, named
    `<app>-domain`, `<app>-api` and `<app>-kit` and used as `domain`, `api` and `kit`.
  - Each crate starts with `#![forbid(unsafe_code)]`. `crates/domain`, `crates/api` and
    `crates/kit` each have their own `clippy.toml` (the Rust guide, "The architecture's rules as
    lists").
  - `build.rs` is the shape's copy, which embeds `web/dist` (`src/assets.rs`).
  - `web/` is a Bun workspace of the project. Its `oxlint.config.ts` uses the `web` preset with the
    layer map `app`, `features`, `ui`, `api`, `common`, `text` and `dev`. Its `tsconfig.json`
    extends `tsconfig.web.json`.
- **`check` runs both.**
  - The Cargo gates run on the project. The first step of their build lane is `bun run --cwd web
    build`, so `web/dist` exists before clippy, the tests and the component build read it. That
    step is never cached: git ignores `web/dist`, so a cached pass would not bring it back.
  - The Bun gates run on `web/`. Lint and format run over the repo, and oxlint loads
    `web/oxlint.config.ts` for the files under it. The tests run with the repo's `bun test`.
    `types:web` runs `tsc` with `web/tsconfig.json`. knip treats `web/` as a workspace with the
    entries of the shape.
- **Placement compares sets.** The host's toolchains are:
  - the package manager of `packageManager`;
  - Cargo, when the root `Cargo.toml` holds a `[workspace]`;
  - the toolchains of its projects' shapes.

  The gate passes when the host has every toolchain the app's shape names. A Bun-only repo is
  refused for a wasm app; a repo that already holds one takes the next.
- **`new-app` copies the kit template.**
  - `shapes/rust-wasm/kit.json` pins the template (`templates/wasm-app` of the kit) at a commit.
    `new-app` renders the shape, copies the template at that commit over it and replaces the
    template's app name with the new one, in one pass. The kebab name takes the app's kebab name,
    the snake name its snake name; a name without a hyphen takes the snake name in a Rust
    identifier or path and in a `.wasm` file name, the kebab name elsewhere. A word that only holds
    the name (`portals`) keeps it.
  - It writes `kit.lock` in the format of the kit's `lf-kit update` and `lf-kit verify`: the
    template, repository, path and version from the template's `kit.lock.template` (not copied),
    the commit, the new app's name as `app`, and the SHA-256 of every file it copied, read after
    `new-app` has formatted the copy (oxfmt, `cargo fmt`: the new crate names can reorder
    imports). A pin whose version is not the template's is refused.
  - The template's protected core (its `PROTECTED`) stays the kit's, so `lf-kit verify` passes on
    a fresh copy: a protected file keeps the template's text over the shape's, also a config of
    the shape's closed set, and gets it back after the formatters. A protected config that does
    not meet the shape's comparison gets a note, and `toolchain-config` in `check` reports it
    until the kit's copy meets it.
  - The template supplies the app. The shape supplies the configuration: the toolchains' configs,
    each crate's `clippy.toml` and `build.rs`. A config of the template's is kept when it passes
    `toolchain-config` (a list a product may narrow or extend), and `build.rs` when it equals the
    shape's copy. Otherwise the shape's copy is used, and `new-app` says so.
  - The shape's `web/` configs fill in where the template has none. `package.json` and
    `.gitignore` are merged.
  - The copy takes regular UTF-8 files and keeps their executable bit (`kit.lock` lists the
    executable ones). It refuses a symbolic link and a dependency on a package of the kit's own
    workspace (`workspace:*`), which does not install outside the kit, and writes nothing then.
  - The fetch is the copy's only network access. It takes the kit repository only
    (`KIT_REPOSITORY` in `src/kit-template.ts`), over https, at the pinned 40-hex commit (never a
    branch or tag), checks that the checked-out commit is the pin, and runs git without the
    user's or the system's config, without any `GIT_*` variable of the caller, and without
    following an HTTP redirect. It fails closed: it fetches only when its caller allows the
    network, which `new-app`'s defaults do and a test does only with `LOOPFACTORY_NETWORK=1`;
    in a test run it also refuses without that variable.

The kit has no release yet, so the pin is a commit and `version` says `unreleased`. The pinned
template does not install on its own yet: its `web/package.json` takes `@loopfactory/tokens`
from the kit's workspace, so `new-app` refuses it until the kit publishes that package or
vendors it into the template. Until the kit's templates pass the shape, an app made from them
is not green either. The harness's test copies a fixture template made from the shape itself;
it passes `check` with both toolchains, unedited.

Up: [guides](index.md).
