---
type: decision
title: Enforcement by one check and server rules, with one local hook
status: accepted
date: 2026-12-02
---

# 0005. Enforcement by one check and server rules, with one local hook

## Context

The predecessor enforced rules with several local hooks: a branch guard, a push block, a
commit-message check, an index refresh, and a tool-call hook that asked before a frozen
acceptance test was edited. Hooks made the setup slow and hard to follow, differ per machine and
can be skipped. Once the repo is public, text and code from outside also reach agents that run
with the owner's rights.

## Decision

Rules live in three places:

1. **`loopfactory check`**: every rule is pure code, with the same result locally and in CI.
2. **GitHub rulesets and roles**: `main` requires a PR, a code-owner review and green checks, with
   no bypass; only the owner merges; agents work through a machine account with write access
   only; release tags are signed and cannot be moved.
3. **A sandbox without credentials** for analysing foreign code.

One local hook remains: a pre-commit secret scan of the staged files.

The hook that asked before a frozen acceptance test was edited is replaced by a code-owner review
on `acceptance/` plus a notice in `check` that names every changed frozen file.

## Reasons

- A prose rule or a local hook does not bind a model or a contributor; a server rule does.
- A secret pushed to a public repo is leaked at the push, before any CI run, and scanning a staged
  diff takes well under a second. That is the one case where a local hook is the right place.

## Consequences

- While the repo is private, rulesets may not be available on the current plan. `rulesets apply`
  detects the refusal, changes no ruleset, prints "deferred: applied at the public switch" and
  exits 3; the deferral is recorded in the [plan, section 20](../plan/unverified.md). Going public is blocked on an apply
  that exits 0.
- See the amendment below for who merges and with which account.
- Injected instructions are handled by a skill and tested by eval cases with fixed checks; the
  skill is kept as insurance even when rarely used.

## Amendment (2026-12-02)

The parts of this record that name a machine account, "only the owner merges", the code-owner
review on `main` and the code-owner gate on `acceptance/` are no longer decided: the leading
option below drops the code-owner review and needs another gate for frozen acceptance files.
How a solo maintainer and his agents share the public repo is open until the public switch. The
leading option keeps the owner's account, gives agent sessions a narrow fine-grained token and
puts a gate on the server for foreign PRs; the machine account is the alternative. Both, and what
the leading option does not protect against, are in the
[plan, section 14.1](../plan/security.md#141-open-decision-maintainer-and-agents-on-the-public-repo).

Until the public switch the repo is private, agent sessions use the owner's account, and an agent
may merge after a green check and a green blind review. The rest of this record stands.

Details: [plan, section 14](../plan/security.md).

## Amendment (2026-12-04): one plugin hook, the report cap

A second local hook is allowed, in the plugin and not in git: a `SubagentStop` hook that returns
a report of one of the plugin's agents once when it is over its word cap (a worker 200, the
reviewer 400; [plan, section 8](../plan/planning.md)). Prose did not hold the cap: the reviewer's
report case passed 2 of 3 with the cap in its text, and the `worker-report` skill failed it in
every run ([agent baselines](../spikes/agent-baselines.md),
[skill baselines](../spikes/skill-baselines.md)). The hook fires only when a subagent stops, not
on main-session turns; it costs one Bun start (about 7 ms, measured over 50 calls) and no tokens
unless it blocks, and a block costs one more turn of the agent that wrote the long report. Any
further local hook still needs an eval case that shows it helps and a measured cost per turn.

## Amendment (2026-12-14): a third plugin hook, the secret guard

A `PreToolUse` hook on `Bash`, `Read` and `Grep` (`hooks/guards/secret-guard.ts`, issue #5) holds
commands that would print a secret value into the session (`cat .env`, `printenv`,
`kubectl get secret -o yaml`, `bao kv get`, password-manager reads) and reads of secret files with
`ask`: a person in the permission prompt may allow one
command, a headless run has nobody to answer and is refused, and the reason names the broker way.
A repo extends the list under `secretGuard.commands` in `harness.config.ts`, read as text, never
run. Its promise is deterministic, so unit tests of the matcher stand in for the eval case:
`prompt-tdd` asks no case for `hooks/guards/`, but the guards stay in the record hashes, so a
guard change stales the records. It costs one Bun start per call (about 8 ms, measured over 50
calls) and no tokens unless it asks. It fails closed (since 2026-12-22): a crash or a timeout of
the hook would let the command run, so an error, a line it cannot read to its end, more than 16 KB
of commands and slow repo patterns are answered with `ask`. Best effort: least privilege and
short-lived credentials on the platform are the real protection.

## Amendment (2026-12-18): a fourth plugin hook, the machine guard

A tool guard in `hooks/guards/` on `SessionStart` and on `PreToolUse` of `Agent` tells the
session the machine's verdict (`throttle` with the number of agents still safe to start, or
`stop`) as context, silent on `ok`; it blocks only when a repo sets `machine.block`. Its promise
is deterministic and unit-tested like the secret guard's; the eval case
`dispatch-machine-throttle` covers the matching `parallel-dispatch` change, with the guard
switched off in eval runs. It costs one Bun start and two short commands, under 100 ms per call
even on a heavily loaded laptop, and no tokens on `ok` ([ADR 0015](0015-machine-guard.md)).

## Amendment (2026-12-22): the secret guard's hook also holds unpinned runs

Twice in one week an agent ran `bunx tsc` where TypeScript was not installed, and Bun fetched and
ran `typescript@latest`; the written rule against it did not hold. The `PreToolUse` hook on `Bash`
now refuses (`deny`) a command that would download a package without an exact version and run it
(`bunx`, `npx`, `npm exec`, `pnpm dlx`, `yarn dlx`, `deno run npm:…`, `uvx`, `pipx run`,
`go run …@latest`, `npm create`) or that sends a download straight into a shell, and names the command that
works, such as `bunx --no-install tsc` (`hooks/guards/run-guard.ts`). A tool that `bunx` or `npx`
finds in `node_modules` or on the PATH passes. It is a `deny` and not an `ask`, because a pinned
form always exists and no person has to decide. It fails open, the other way round from the secret
guard: a false alarm on every `bunx` costs more than a rare miss, so what it cannot know (a
directory from an unknown variable, a script that calls a runner, a tool that an install or any
script earlier in the line may have brought) passes. Where `package.json` has a script of the
tool's name, the answer names `bun run <name>` and no version: the package of that name on the
registry may be somebody else's. It runs in the secret
guard's process, after that guard has let the command pass and for about 200 ms (looked at between
commands and lookups, not inside a single one), so a question about a secret never waits for it. The
price: a yes to that question also lets a `bunx` in the same line run. It adds about 1 ms and no start, and no tokens unless it refuses;
it is unit-tested like the other guards.
