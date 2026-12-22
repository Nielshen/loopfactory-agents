---
type: decision
title: Foreign code runs in a container, on macOS one virtual machine per run
status: accepted
date: 2026-12-02
---

# 0009. Foreign code runs in a container, on macOS one virtual machine per run

## Context

`loopfactory review-external <n>` runs the tests and checks of a PR from someone else on the
maintainer's machine ([section 14](../plan/security.md)). That code must find no token, no
network after its dependencies are fetched, and nothing outside a temp folder. On macOS three
tools offer a sandbox: Apple's `container` CLI, Claude Code's sandbox runtime and `sandbox-exec`
([spike](../spikes/review-external-sandbox.md)).

## Decision

Every run of a fork's code is a throwaway container from one Bun image pinned by digest. On macOS
the runtime is Apple's `container`, where each container is its own lightweight virtual machine; on
Linux `docker` or `podman` with the same flags plus `no-new-privileges` and a process cap. Each run
gets a read-only root, a tmpfs `/tmp`, no capabilities, a fixed environment of literal values and
only the work folder mounted. Only `bun install --config=/dev/null --ignore-scripts` has network
and a writable work folder; tests and checks run with `--network none` and the work folder
read-only. The git data and the review file stay outside the mounted folder.

The reviewing model needs a login and the network, so it does not run inside the container. It is
a separate Claude Code process, never the maintainer's write-capable session, with the isolation of
a live eval run: no settings, an environment without any token, no session kept, only `Read`,
`Grep` and `Glob` inside the temp folder and `Write` into its own folder (a `PreToolUse` hook
enforces this, `dontAsk` denies the rest) and no `Bash`. Claude Code's OS sandbox wraps only
`Bash`, so it adds nothing to this agent; the tool list, the hook and `dontAsk` are the boundary.
It reads the fetched code as data and writes only the review file.

## Reasons

- A virtual machine per run is a boundary that does not depend on listing every host path or
  every service right: the guest sees only what is mounted.
- `sandbox-exec` and the sandbox runtime built on it share the host kernel and user and need a
  profile that allows what Bun touches and denies the rest; the tool is deprecated. They remain
  the seat belt for the agent's own `Bash`, not the boundary for foreign code.
- The same flags on Linux keep one implementation; the image and its digest are the only pin.

## Consequences

- macOS needs Apple's `container` installed and its system started; Linux needs `docker` or
  `podman`. Without one, `review-external` exits 1 and says which.
- About one second of start-up per run, and one image to keep current through Renovate.
- On Linux the container shares the host kernel: weaker than the virtual machine, and not yet run.
- A fork that needs install scripts or the network in its tests fails in the sandbox; the review
  says so, and the maintainer decides.
