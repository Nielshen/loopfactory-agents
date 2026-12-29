---
type: decision
title: The architecture of a wasm app, one component with an embedded frontend
status: retired
date: 2026-12-18
---

# 0014. The architecture of a wasm app, one component with an embedded frontend

**Retired on 2026-12-19, never accepted:** the first product no longer builds its apps as wasm
components, and no new app starts from this record. The shape `rust-wasm` and its rules are still in
the harness; the [guide](../guides/wasm-app-architecture.md) holds what they check. The text below
is the proposal of 2026-12-18.

## Context

The first product builds its new apps as Rust WebAssembly components on wasmCloud 2, each with a
static React frontend embedded in the component. The first real app becomes the template every
later app is copied from, so its structure is decided once, here, and not rediscovered per app.

The fixed points: a component for `wasm32-wasip2` with WASI P3 interfaces where the kit's
template uses them; `wstd`, `wit-bindgen` with `async-spawn` at an exact pin, and `axum` without
default features; React, TypeScript, Vite and shadcn/ui built to static files and embedded by
`build.rs`; platform data only through platform capabilities over NATS; a short curated list of
crates and npm packages, with nothing else allowed; one host group per tenant environment, a
fresh instance per request, a shared CPU limit and a response timeout of 15 to 30 seconds.

ADR 0013 (the language quality contract, proposed in
[pull request 28](https://github.com/Nielshen/loopfactory-agents/pull/28)) covers lint, tests
and the supply-chain gates. This record covers how the app itself is built.

## Decision

**The host seam (owner).** App and kit code reach the host only through `wasi:*` interfaces and
the kit traits. Everything host-specific, the `wasmcloud:*` imports and the types of host
plugins, lives in one adapter module per component, `host.rs`; no other module imports
host-specific bindings. A component can then move to another host, such as Spin or a plain
Wasmtime host, without a rewrite of the app. A test enforces it by searching for `wasmcloud`
bindings outside `host.rs`.

**The curated list is the only source of dependencies.** Its public source of truth is
[the kit's `curated/README.md`](https://github.com/Nielshen/loopfactory-kit/blob/main/curated/README.md).

| Topic | Choice |
|---|---|
| Shared types | Rust types are the source; `ts-rs` generates TypeScript into a committed directory; `check` fails on drift. `/api/v1`, additive within a version. One error envelope `{"error": {"code", "message", "fields", "requestId"}}` over HTTP and NATS. RFC 3339 strings, string ids, no 64-bit integers on the wire, internally tagged enums. `garde` on the server; hand-written guards in the client |
| Networking | A backend-for-frontend on the same origin. One fetch client with timeouts, bounded retries with jitter and idempotency keys. Cursor pagination. `ETag` with `304` and `If-Match`. One polled sync endpoint with backoff. A `__Host-` session cookie, `Sec-Fetch-Site` with an `Origin` fallback and a custom header against CSRF, a strict content security policy. One client module per platform capability on `kit::bus`, nested timeouts, no retry in the handler, one error-mapping function, the request id in a NATS header. Outgoing HTTP only through `kit::http` to hosts in `app.toml` |
| Layout | A Cargo workspace inside a Bun workspace, one app per `apps/<name>`: the component crate, `crates/domain`, `crates/api`, `web/`, `fixtures/`, `app.toml`. One kit copy per repo under `crates/` |
| Placement | A wasm app with a frontend is one project with two toolchains, a Cargo project that hosts a nested Bun project, and one shape. The harness must let a shape name a set of toolchains and let placement accept a host that has them all |
| Stateless design | Nothing in memory between requests. Sessions and state in key-value or Postgres. Compare-and-set on revisions with a bounded retry. One SQL statement per write. Idempotent handlers. Background work in JetStream consumers or platform jobs |
| Testability | Pure domain and type crates tested natively; routes against in-memory fakes of the kit traits; golden JSON fixtures read by Rust and TypeScript; a smoke test under `wash dev` with fake capabilities; end to end against a preview |
| Observability and config | JSON log lines with allow-listed fields and a request id; metrics derived from logs and the gateway; `wasi:config` parsed into one typed struct per request |
| Performance and size | A size budget in CI; each asset embedded once, compressed; no setup work on the request path; body and page caps |
| Upgrades | WIT versions only in `wit/` and `host.rs`; `wit-bindgen` moves only with the host; the smoke test runs on every host bump |

## Options considered

- **Shared types.**
  - `specta` with `specta-typescript`: the same idea with richer exporters, but its 2.0 line is
    still a release candidate and it is not on the curated list. Rejected.
  - `typeshare`: needs a separate CLI binary to mirror and pin, and annotates rather than reads
    serde in full. Rejected.
  - `utoipa` with an OpenAPI client generator: gives a client and a published contract, at the
    cost of a second annotation layer and an npm code generator the list does not hold. Kept for
    the day an API is offered to third parties; not for an app's own frontend.
  - Types from WIT: WIT describes the component's boundary to its host, not its JSON API, and
    its types (variants, resources, `u64`) do not map to JSON without a second convention.
    Rejected.
  - Hand-written types on both sides, as the template has today: drift is found only at run
    time. Rejected.
- **Error format.** RFC 9457 problem details are the standard, but the kit's template and the
  capability protocol already use the small envelope, and one shape over HTTP and NATS is worth
  more than the media type. Rejected for now; the envelope's fields map onto it if an API goes
  public.
- **Client-side validation with a schema library** (zod and others): not on the list, and a
  second schema to keep in step. Guards plus shared fixtures instead.
- **Realtime from the component** (server-sent events, WebSocket, long poll): ruled out by the
  response timeout and because a component cannot subscribe inside a request.
- **A separate static host or CDN for the frontend:** a second origin, CORS, and a UI that can
  be a version apart from its API. Rejected; one artifact deploys and rolls back as one.
- **Modules instead of crates for `domain` and `api`:** less ceremony, but the direction of
  dependencies is then a convention. Crates let Cargo enforce it and let a pure crate move
  behind a platform capability later.
- **A workspace per app,** as the template is today: every app compiles and locks its own copy
  of the same dependencies. Rejected inside a product repo; kept for the template, which must
  stand alone.
- **Two shapes or two repos for the Rust part and the frontend:** they are one deployable with
  a fixed build order and shared fixtures. Rejected. ADR 0013 notes that a `cargo` shape cannot
  land in a Bun host until placement learns mixed hosts; this record names that as required
  work, not as the target.
- **In-memory caches and pooled instances:** a pooled instance would keep state, but the
  platform runs a fresh one per request, and code that relies on either breaks on the other.
  Rejected.
- **Raw and compressed copies of every asset in the component:** simplest to serve, but it
  roughly doubles the frontend's share of the size. Rejected.
- **A metrics client in the component:** an extra host interface per app for what logs and the
  gateway already give. Rejected.

## Consequences

- The kit traits must grow before the first app is done: headers on bus requests, key-value
  `create`, `update` with a revision and a time to live, a database trait, an outgoing HTTP
  client, a clock and an id source.
- The combination `wstd-axum` with `wit-bindgen`'s async imports, and the `Send` bound `axum`
  puts on handlers, are unproven and must be settled by a spike in the first app; the guide's
  list of unverified points said why.
- The harness needs shapes with more than one toolchain and placement that accepts mixed hosts.
- Agents write the fetch client, the guards, the router glue and the idempotency store per app,
  from the template, with tests; that is the price of the short dependency list.
- Budgets, timeouts and intervals are starting values until the first app is measured.

Up: [decisions](index.md).
