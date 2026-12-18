---
type: guide
title: Architecture of a wasm app (proposed)
description: The reference pattern for a web app built as one Rust WebAssembly component with an embedded React frontend, covering shared types, networking, layout, stateless design, tests, logs and config, size, and upgrades.
---

# Architecture of a wasm app (proposed)

**Proposed** with [ADR 0014](../decisions/0014-wasm-app-architecture.md). The stack and the
[host seam](#core-rules) are the owner's decisions; the rest is a recommendation read from the
sources at the end on 2026-12-18 and not yet run. [Unverified](#unverified) lists what the first
app must settle. The `rust-wasm` shape should point to this guide.

This guide covers how an app is built. Lint, test tooling and the supply-chain gates are the
Rust quality guide's.

## The stack

- **Backend:** one Rust component for `wasm32-wasip2`, with WASI P3 interfaces where the kit's
  template uses them, on wasmCloud 2. It imports `wasi:http`, `wasi:config`, `wasmcloud:nats`
  (core, key-value, JetStream) and `wasmcloud:postgres`, and nothing else.
- **Async and routing:** `wstd`, `wit-bindgen` with `async-spawn` at the kit's exact pin, and
  `axum` without default features.
- **Frontend:** React, TypeScript, Vite and shadcn/ui, built to static files and embedded in the
  component by `build.rs`. The same component serves the UI and `/api`.
- **What you may build with:** only the
  [curated list](https://github.com/Nielshen/loopfactory-kit/blob/main/curated/README.md).
  Nothing outside it may be added: no other crate, no other npm package, no git dependency. What
  the list lacks you write yourself, with tests, or you ask the platform for it.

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
2. **Only the curated list.** See above. _Why:_ every dependency is code that runs with the
   build's rights (build scripts, procedural macros) and that someone must answer for.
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

## 1. Shared types

**Use `ts-rs`.** Rust types in `crates/api` are the source; TypeScript is generated.

- Derive `serde::Serialize` or `Deserialize`, `garde::Validate` on inputs, and `ts_rs::TS`.
  Keep `ts-rs` a native-only dependency behind `cfg_attr`, so that it is not compiled into the
  component.
- **Generate in one test.** One test in `crates/api` writes every root type into
  `web/src/api/gen/`. `check` runs it and then fails if `git diff --exit-code` on that
  directory is not clean. Commit the generated files: the frontend builds without a Rust
  toolchain, and a reviewer sees an API change as a diff.
- **Declare the tree in `generated`** of `harness.config.ts`, with `regenerate: 'changed'`:
  `check` then fails on a file without its `@generated` header and on a change under
  `web/src/api/gen/` without a change to `crates/api`, and it runs the generating test when
  either changed. That run is what catches a source change followed by a hand edit of the
  output. It costs the test's compile and run, on those pull requests only, and the CI job
  that runs the `rules` part needs the Rust toolchain; without it the run fails as "command
  failed". Leave `regenerate` at its default `'never'` only where CI has no such toolchain:
  the header and diff checks still run, in milliseconds.
- **Version in the path:** `/api/v1`. Within a version only add: a new route, a new optional
  field. Removing or renaming a field, changing a type or adding a variant to an enum that
  clients match on is a new version. Old tabs keep running old JavaScript after a deploy, so
  the API must stay compatible with the previous build; send the build's id in a response
  header and let the client offer a reload when it differs.
- **Field names:** `#[serde(rename_all = "camelCase")]` on every type, so the wire matches
  TypeScript habits and no hand mapping exists.
- **Error envelope, one shape everywhere,** over HTTP and over NATS:
  `{"error": {"code": "...", "message": "...", "fields": {...}, "requestId": "..."}}`.
  `code` is a closed enum in `crates/api` (`unauthenticated`, `forbidden`, `not-found`,
  `invalid`, `conflict`, `rate-limited`, `timeout`, `unavailable`, `internal`). The client
  branches on `code` and the HTTP status, never on `message`. `fields` maps a field path to a
  message for `invalid`.
- **Dates** are RFC 3339 strings in UTC (`time` with its RFC 3339 serde module, typed as
  `string` for TypeScript). Durations are integer seconds or milliseconds with the unit in the
  name (`timeoutMs`).
- **IDs** are strings: UUID v7 for what the app creates, opaque strings for what a capability
  returns. Wrap each in a newtype (`ProjectId(String)`).
- **No 64-bit integer on the wire.** JSON numbers lose precision above 2^53, and `ts-rs` types
  `i64` and `u64` as `bigint`, which `JSON.parse` never produces. Use `u32`, or a string for
  sequences, revisions and cursors.
- **Enums and unions:** unit enums as strings in kebab-case; data-carrying enums internally
  tagged, `#[serde(tag = "type", rename_all = "kebab-case")]`, which becomes a discriminated
  union in TypeScript. No untagged enums: they are ambiguous to parse and to narrow.
- **Optional fields:** `Option<T>` with `skip_serializing_if` and `default` together, typed
  optional (`field?: T`). Do not mix `null` and absent.
- **Validate on the server, always.** `garde` on every input type, called by one extractor that
  also caps the body size. Reject unknown fields on browser input
  (`#[serde(deny_unknown_fields)]`). Do **not** reject unknown fields in a capability's reply:
  the platform must be able to add a field within a version.
- **Validate at the client's edge by hand.** No schema library is on the list. The fetch
  client checks the envelope and the discriminants it switches on with small guards in
  `api/guards.ts`; a `switch` on a union has a `default` branch for a variant it does not know.
  Form validation in the browser is for comfort only and repeats the server's limits as
  generated constants where it can.

_Trade-off:_ `ts-rs` generates types only, no client and no runtime schema, so the route table
is written twice (router and `client.ts`). The golden fixtures close that gap.

## 2. Networking

### Browser to component

- **Same origin, relative URLs.** The session is an opaque handle in a cookie named with the
  `__Host-` prefix, `HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`. Nothing about the session
  is readable by JavaScript and nothing is kept in `localStorage`.
- **CSRF:** `GET`, `HEAD` and `OPTIONS` never change state. Every other method must pass, in
  one middleware: `Sec-Fetch-Site` is `same-origin` (when the header is absent, `Origin` must
  equal the app's own origin; a missing or `null` origin is refused), a custom header that the
  client always sends, and `Content-Type: application/json`.
- **Content security policy** on every HTML response, set by the component:
  `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`,
  `frame-ancestors 'none'`. No inline script, no script from another origin. Also
  `X-Content-Type-Options: nosniff` and a `Referrer-Policy`.
- **One fetch client** (`api/client.ts`), used by every screen:
  - a timeout on every call through `AbortSignal.timeout`, shorter than the host's response
    timeout (10 seconds as a start);
  - a typed result, never a thrown error: `{ok: true, value}` or `{ok: false, status, error}`;
  - retries only for `GET` and for writes that carry an idempotency key: at most two, with
    exponential backoff and full jitter, on a network error, 502, 503 and 504, and on 429 after
    `Retry-After`; never on another 4xx;
  - `401` leads to the login route, once.
- **Idempotency keys.** A write that creates something or cannot be repeated safely takes an
  `Idempotency-Key` header (a UUID from the client, one per user action, the same on every
  retry). The handler claims the key with a key-value `create` (which fails when the key
  exists) with a time to live, stores the outcome under it, and answers a repeat with the
  stored outcome; a repeat while the first is running gets `409`, the same key with another
  body `422`.
- **Pagination by cursor.** `?limit=` (capped by the server, 100 at most) and `?after=` with an
  opaque string cursor; the response carries `items` and `nextCursor`. No offsets: they skip
  and repeat when rows change, and they cost more with depth.
- **ETag and 304.** A read whose state has a revision (a key-value revision, a row version)
  sends a weak `ETag` made from it and answers `If-None-Match` with `304` before it builds the
  body. A write that replaces state takes `If-Match` and maps a mismatch to `412`; that is the
  same compare-and-set the store does. API responses are `Cache-Control: no-store` unless they
  use an `ETag`, then `private, no-cache`.
- **Polling, not streaming.** One sync endpoint per screen that returns everything that
  changed after a cursor, not several polls. Poll only while the tab is visible, with a base
  interval of a few seconds and jitter; double the interval on every error up to a minute and
  reset it on success. A long poll is not possible either: a component cannot subscribe inside
  a request.

### Component to platform capabilities

- **One client module per capability** in `src/platform/`, written against `kit::bus`, with a
  typed request and reply from `crates/api` or the kit's protocol types. Handlers never build a
  subject or parse a reply themselves.
- **Timeouts nest.** Each bus call has its own timeout (2 to 3 seconds as a start); the sum on
  a request's path stays under the handler's budget, which stays under the browser's timeout,
  which stays under the host's response timeout. Calls that do not depend on each other run
  concurrently.
- **No retry in the handler.** The browser retries, and a second layer of retries multiplies
  load when a capability is slow. The one exception is a compare-and-set loop.
- **Error mapping in one function:**

  | From the bus | To the browser |
  |---|---|
  | timeout | `504`, `timeout` |
  | no responders, disconnected, connection error | `503`, `unavailable` |
  | denied by the grant | `500`, `internal`, and a log line: the manifest is wrong |
  | a reply that is not the expected JSON | `502`, `unavailable` |
  | the capability's error envelope | its `code` mapped to the status; the app's own message |

- **Tracing:** every bus request carries the request's id in the NATS header `Lf-Request-Id`,
  and the session handle in a header, never in the subject or the log.
- **Version in the subject** (`….v1.…`), for the same reason as `/api/v1`.

### Outgoing HTTP

- Only through `kit::http`, only to hosts named in `app.toml` (`allowedHosts` on the workload).
  Private and special address ranges are refused by the host.
- Set a connect and a total timeout, cap the response size, do not follow a redirect to a host
  that is not allowed, and never forward the browser's cookies or the session handle.
- Prefer a platform capability when one exists (mail, media, models): it holds the credential,
  the component does not.

## 3. Stateless design

- **No memory between requests.** A `static`, a `LazyLock` or a thread-local is rebuilt in
  every instance. That also makes lazily built values a cost paid on every request: do not
  compile a regular expression or parse a large table at first use.
- **Sessions** are resolved per request from the handle: by the identity capability, or from a
  key-value entry keyed by the handle's hash. Never keep the handle itself as a key, in a log
  or in a URL.
- **Key-value for small state with a revision:** `get` returns the value and its revision;
  write with `create` (new keys only) or `update` with the expected revision. On a revision
  mismatch re-read, re-apply and retry, at most three to five times, then answer `409`. Never
  read-modify-`put`: two instances lose one of the writes.
- **Keys are built from validated parts only** (`<kind>.<id>`), so no input can reach another
  key's space. Use a time to live for anything that expires (idempotency keys, login state).
- **Postgres for relational state.** The host interface offers single statements with
  parameters and a batch without parameters; there is no transaction held across calls. Make
  each write one statement (`INSERT … ON CONFLICT`, a `WITH` chain, an `UPDATE … WHERE
  version = $n`), build SQL with `sea-query`, pass every value as a parameter, and keep the
  batch call for migrations, which run as a platform job, not in a request.
- **Idempotent handlers.** `PUT` and `DELETE` by their meaning; `POST` through an idempotency
  key or a natural unique key. A JetStream consumer sees a message at least once: derive the
  effect's key from the message, publish with a message id so the stream drops duplicates, and
  acknowledge only after the effect is stored.
- **Background work never runs in a request.** A handler that needs slow or later work writes
  an event to a stream and returns `202` with a status URL. The work runs in a JetStream
  consumer (the component's exported message handler, with the stream and the consumer
  provisioned by the platform from `app.toml`) or as a platform job. A task spawned in a
  handler ends with the response.
- **Caching:**
  - the browser: hashed assets `immutable` for a year, `index.html` and the API revalidated
    with `ETag`;
  - the server: only in key-value, with a time to live, keyed by everything the answer depends
    on (tenant, user or role, parameters); never cache a permission decision longer than a
    session check lasts; never cache in memory.

## 4. Testability

A hexagonal split, with the ports being the kit traits.

| Level | What runs | Where |
|---|---|---|
| Domain | `crates/domain`: pure functions and types, property tests where rules have many cases | native, every `check` |
| Types | `crates/api`: validation limits; every golden fixture parses, and serialises back to the same JSON | native, every `check` |
| Routes | the real router against the kit fakes: status, headers, cookies, CSRF refusals, error mapping, compare-and-set under concurrent writers, idempotency replays | native, every `check` |
| Seam | the rules `host-seam` ([core rule 1](#core-rules)) and `manifest-names`; `app.toml` against the local grants | every `check` |
| Frontend | `client.ts` against a fake `fetch` and a fake clock (timeout, retry, backoff, 401); guards against the same golden fixtures; components with Testing Library and axe | `bun test`, every `check` |
| Smoke | the built component under `wash dev` with a local NATS and a small responder that answers capability subjects from the fixtures | the product's CI |
| End to end | the product's acceptance specs against a preview deployment: sign in, one read, one write | before release |

- **`host.rs` holds no logic to test.** It converts types and calls the host. Anything with a
  branch belongs behind a trait, where a fake reaches it.
- **Fakes live with the traits** (`kit::fake`): in memory, recording their calls, able to fail
  on demand (timeout, denied, revision mismatch). A test never needs a runtime, NATS or a
  cluster.
- **Golden fixtures are the contract.** `fixtures/api/v1/<route>.<case>.json` for the app's
  API, and the kit's protocol fixtures for each capability. The Rust test and the TypeScript
  test read the same files, so a change on one side fails the other. Serialising back and
  comparing finds a field the Rust type silently drops, without refusing unknown fields at run
  time.
- **Time and randomness are inputs.** Pass a clock and an id source through the host trait;
  the fakes return fixed values.
- **The end-to-end runner is harness tooling,** not an app dependency.

## 5. Observability and config

- **One log function, JSON lines on standard error.** Fixed fields: `ts`, `level`, `event`,
  `requestId`, `route` (the template, never the raw path), `status`, `durationMs`, and an error
  `code` and `cause`. Log one line per request at the end, and one per failed dependency call.
- **Never log:** cookies, the `Authorization` header, the session handle, a request or reply
  body, a query string, a config value, a credential the host passed in an error. Log
  allow-listed fields only; an error from the host goes through a function that names its kind,
  not its text, when the text can echo input.
- **Request id:** take the gateway's id when it has the expected form, else create a UUID v7.
  Put it on the response (`Lf-Request-Id`), in the error envelope, in every log line and on
  every bus and outgoing HTTP call.
- **Metrics are derived, not pushed.** The per-request log line and the gateway's metrics give
  rate, errors and duration per route. The component imports no metrics client. A
  business-level count is a log event with a stable `event` name.
- **Config through `wasi:config`, parsed into one typed struct** (`settings.rs`) at the top of
  the request, before any work. There is no start hook, and a fresh instance may serve each
  request, so parsing must be cheap and total: every key read once, validated, with defaults in
  one place. A missing or malformed required key answers `500` with `internal` and logs the
  key's name, never its value. Nothing else reads config.
- **No secret in config.** Credentials belong to the host's bindings; the component never
  holds one.

## 6. Performance and size

- **Budgets, checked in CI:** the release component 4 MiB at most as a start, the initial
  JavaScript 250 kB compressed at most. Print the size and its change on every pull request.
- **Release profile:** `opt-level = "s"`, `lto = true`, `codegen-units = 1`, `strip = true`.
- **Embed each asset once, compressed.** The frontend build compresses text assets (the build
  script can use the runtime's built-in zlib; no package is needed) and `build.rs` embeds the
  compressed file where it is smaller, the raw file otherwise. Serve it as stored with
  `Content-Encoding` and `Vary: Accept-Encoding` when the client accepts it, and inflate with
  `flate2` for the rare client that does not. Storing raw and compressed copies side by side
  doubles what the frontend costs in the component.
- **Frontend:** split routes with dynamic `import()`, so the first screen does not load the
  rest; no icon or chart library by whole-package import; fonts as `woff2`, subset.
- **Cold start is every request.** Keep the path from entry to handler free of setup work: no
  regular expression compiled per request (write the check by hand or validate with `garde`'s
  built-in rules), no large table built at first use, config parsing in microseconds.
- **Memory per instance:** cap request bodies (64 KiB unless a route says otherwise), cap page
  sizes, never collect a whole stream or result set, and stream rows from Postgres. Embedded
  assets are part of the module's data and shared by the runtime between instances; a buffer
  the handler allocates is not.
- **Avoid heavy crates even when listed:** `regex`, `chrono` (use `time`), `image`, `tokio`
  and anything for documents belong in an app only when a feature needs them. Each one is
  size, build time and review surface. Check the size change in the pull request that adds it.
- **Count round trips.** Every bus call costs a network round trip and the environment shares
  one CPU limit. One sync endpoint, concurrent calls, and `304` before the work keep polling
  cheap.

## 7. Upgrade-proofing

- **WIT versions appear in two places only:** `wit/` and `src/host.rs`. The kit traits carry
  no version and no host type; their error type is the kit's own.
- **`wit-bindgen` is pinned exactly and moves only with the host.** The async part of the
  component model is still changing, so bindings and host must match; a bump is a kit pull
  request with the smoke test green, then a rebuild of every app.
- **What breaks when things move:**

  | What moves | What breaks | Where it is absorbed |
  |---|---|---|
  | wasmCloud minor | a `wasmcloud:*` package version (they are below 1.0, so a minor may break), plugin config, `wash dev` flags | `wit/deps`, `host.rs`, `.wash/config.yaml` |
  | WASI 0.3 point release, `wasi:config` leaving release-candidate | import and export versions, the HTTP body and stream types | `wit/deps`, `host.rs` |
  | `wit-bindgen` | generated names, async task and stream APIs | `host.rs` |
  | `wstd`, `axum` | the entry glue, extractor traits | `host.rs`, `src/http/` |
  | another host | everything `wasmcloud:*` | a second `host.rs` |

- **Commit the component's real imports** (the snapshot the Rust quality guide describes) and
  review any change to it like a new grant.
- **Run the smoke test on every host bump,** before the bump reaches an environment with
  users. An app that is only rebuilt, never retested, is the failure mode.
- **Add a capability by adding a trait,** its fake, the import and the `host.rs`
  implementation, and name it in `app.toml`. Never reach around the kit.

## Unverified

Read from documentation and source, not run:

- **`wstd` and `wstd-axum` together with `wit-bindgen` at the kit's pin.** `wstd` 0.7.0 uses
  WASI 0.3 only when built for a `p3` target, through `wasip3`, which needs a newer
  `wit-bindgen` than the kit pins; built for `wasm32-wasip2` it is a WASI 0.2 runtime with its
  own event loop and its own HTTP export. The kit's template exports the P3 handler through
  `wit-bindgen` and awaits `wasmcloud:nats` there. Whether an `axum` router under `wstd-axum`
  can await those imports is untested. The fallback needs no `wstd` on the server side:
  `host.rs` converts the request and calls the router as a `tower_service::Service`, which is
  all `wstd-axum` does.
- **`Send`.** `axum` requires handler futures to be `Send`. The kit traits use `async fn`
  without that bound, and the fakes hold `Rc<RefCell<…>>`. Either the traits return `Send`
  futures (fakes on `Arc<Mutex<…>>`), or the router cannot call them directly. Whether the
  futures of `wit-bindgen`'s async imports are `Send` is unchecked.
- `ts-rs` 12 writing all types from one programmatic test into a chosen directory, and
  `cfg_attr` keeping it out of the `wasm32` build.
- Whether the host or the gateway already compresses responses, and whether the host passes
  `Content-Encoding` through unchanged.
- The exported JetStream handler under the platform's admission rules, and how the platform
  provisions consumers from `app.toml`.
- The budgets (4 MiB, 250 kB), the timeouts and the polling intervals: starting values until
  the first app is measured.
- How long a host keeps serving an older `wasmcloud:*` or `wasi:http` version next to a newer
  one.

## Sources

- Component model and WIT: <https://component-model.bytecodealliance.org/design/wit.html>
- `wstd` and `wstd-axum`: <https://github.com/bytecodealliance/wstd> (`Cargo.toml`,
  `axum/src/lib.rs`); `wasip3`: <https://crates.io/crates/wasip3>
- wasmCloud 2.14.0, the host's interfaces: <https://github.com/wasmCloud/wasmCloud>
  (`crates/wash-runtime/wit/deps/wasmcloud-nats-0.1.4`, `wasmcloud-postgres-0.2.0`)
- The kit's template: <https://github.com/Nielshen/loopfactory-kit/tree/main/templates/wasm-app>
- `ts-rs`: <https://docs.rs/ts-rs>; `specta`: <https://docs.rs/specta>; `typeshare`:
  <https://docs.rs/typeshare>; `utoipa`: <https://docs.rs/utoipa>; `garde`:
  <https://docs.rs/garde>
- `axum`: <https://docs.rs/axum>
- HTTP semantics, conditional requests: <https://www.rfc-editor.org/rfc/rfc9110>
- The `Idempotency-Key` header:
  <https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/>
- Problem details, the rejected envelope: <https://www.rfc-editor.org/rfc/rfc9457>
- CSRF: <https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html>
- Timeouts, retries and backoff with jitter:
  <https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/>
- NATS key-value and JetStream: <https://docs.nats.io/nats-concepts/jetstream/key-value-store>,
  <https://docs.nats.io/nats-concepts/jetstream>
- Wasmtime, instance memory: <https://docs.wasmtime.dev/>

Up: [guides](index.md).
