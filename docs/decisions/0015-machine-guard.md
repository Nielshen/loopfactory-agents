---
type: decision
title: The dispatching session watches the machine
status: accepted
date: 2026-12-18
---

# 0015. The dispatching session watches the machine

## Context

The main session dispatches agents in parallel, and each agent runs tests, builds and its own
worktree. On a laptop the load reached several times its core count, dozens of git worktrees and
many gigabytes of scratch files were left behind, tests timed out, and the session did not notice
in time. The cap of three agents
at once in `parallel-dispatch` counts agents, not the machine: three agents on an already loaded
machine are three too many, and nothing removed what finished agents left on the disk. The slots
of `loopfactory slot` keep heavy suites apart, but they do not tell the session to start fewer
agents.

## Decision

- **`loopfactory machine`** samples the machine in well under a second, without network: the
  1-minute load against the cores, memory (macOS: the kernel's pressure level through `sysctl`
  and `memory_pressure`, plus `vm_stat`; Linux: `/proc/meminfo` and PSI), free disk of the
  working volume, and the count of `claude`, `bun test`, `cargo` and `rustc` processes. It ends in
  a verdict: `ok`, `throttle` with the number of agents still safe to start, or `stop`. `--json`
  prints the same as data; `stop` exits 1.
- **Thresholds**, each overridable under `machine` in `harness.config.ts`:

  | Setting | Default | Meaning |
  |---|---|---|
  | `stopLoadPerCore` | 2 | `stop` when the load is above 2× the cores |
  | `throttleLoadPerCore` | 1 | `throttle` when the load is above the cores |
  | `stopFreeDiskGb` | 20 | `stop` under 20 GB free |
  | `throttleFreeDiskGb` | 40 | `throttle` under 40 GB free (one more agent) |
  | `stopFreeMemoryPercent` | 5 | `stop` under 5 % free, or the pressure level critical |
  | `throttleFreeMemoryPercent` | 15 | `throttle` under 15 % free, or the pressure level warn (one more agent) |
  | `loadPerAgent` | 4 | the load one agent adds: on a load `throttle`, the safe count is the headroom to the `stop` load divided by it, rounded down |
  | `maxAgents` | 3 | agents at once on `ok`; `throttle` allows at most one less, and 0 when one more agent would reach the `stop` load |
  | `leftoverHours` | 2 | idle time after which a leftover is safe to clean |
  | `block` | false | the guard denies an `Agent` call on `stop` instead of warning |

  On Linux, PSI `full avg10` of 10 or more counts as critical and `some avg10` of 20 or more as
  warn. A reading the sample cannot take counts as no problem: the guard never invents a stop.
- **`parallel-dispatch` keeps "at most three at once"** and adds that the verdict lowers it: the
  session runs `loopfactory machine` before each wave, starts at most the number `throttle` names,
  starts none on `stop`, and cleans up after merges and whenever the verdict is not `ok`. Each
  brief tells the agent to remove its worktree and build output when it is done.
- **The machine guard,** a plugin hook in `hooks/guards/` on `SessionStart` and on `PreToolUse` of
  `Agent`, takes the cheap part of the sample (no process count) and returns the verdict as
  `additionalContext`: on `throttle` how many more agents are safe, on `stop` a strong warning to
  start none and clean up first; `ok` is silent and costs no tokens. It blocks only with `block:
  true`. It reads the top-level `machine` section of `harness.config.ts` as text and never
  imports it; a section that is not plain `key: literal` pairs gives the defaults, so the guard
  can then differ from the CLI, which runs the file. It gives up after 250 ms and fails open: any
  error is silence. `LOOPFACTORY_MACHINE_GUARD=off` silences it; the eval runner sets it, so the
  load of the machine that runs the evals never reaches a run. A repo's own settings can set it
  too (`env` in `.claude/settings.json`), and a `machine` section can loosen the thresholds, so
  neither is silent: at session start the guard shows the user a one-line `systemMessage` naming
  the switch (unless `LOOPFACTORY_EVAL=1` marks an eval run) or each setting looser than the
  default, read outside the sample's deadline, and `loopfactory machine` prints the same as `note` lines. It stays under 100 ms per
  call even on a heavily loaded laptop.
- **`loopfactory machine --leftovers`** lists cleanup candidates with their sizes: worktrees of the
  repo whose branch is merged; worktrees whose branch is gone on the remote but holds commits not
  in the default branch; clean worktrees idle a week; folders beside the worktrees that git no
  longer knows; build folders (`target`, `.turbo`, `.next` and similar) idle `leftoverHours`; the
  harness's own temp dirs; and, with `--scratch <dir>`, entries of a session scratchpad of 100 MB
  or more. A name it does not know is left alone and not listed.

## Safety rules for automatic deletion

`--clean` removes two classes and nothing else:

1. A worktree whose branch is merged: its reflog holds a commit made on the branch itself (a
   branch created and pushed without one never counts, whatever its upstream), and every change
   of its HEAD is in the default branch (HEAD is reachable from it, or merging HEAD into it
   changes nothing, which covers a squash merge). It is clean (no change to a tracked file, no
   untracked file, no file marked skip-worktree or assume-unchanged in `git ls-files -v`, whose
   edits git status hides; a sparse checkout's files outside the cone count too), holds no
   submodule (`git worktree remove` refuses one), holds no commit that only its own HEAD reflog
   reaches (a detached HEAD: neither HEAD nor any commit in that reflog may be off every branch,
   tag and remote; such a worktree is listed for review), not locked, not the working directory of a
   running process, holds no ignored files beyond build output, and neither its last commit, index or HEAD nor any file in it
   changed for `leftoverHours`. It is removed by `git worktree remove` without force, so git
   refuses anything unclean (status runs with untracked files shown whatever
   `status.showUntrackedFiles` says, which could otherwise hide untracked and ignored files), and its branch stays: `git worktree add <path> <branch>` brings it
   back.
2. A temp dir under one of the prefixes the harness itself creates (`src/machine/temp-prefixes.ts`:
   `lf-test-` for every test, and the CLI's own scratch folders), owned by the user, with no
   file in it changed for `leftoverHours` (the newest file counts, not the folder's own time;
   symlinks are not followed), not the working directory of a running process as `lsof` reports
   it (compared as real paths, since macOS's temp dir is behind a symlink), and holding no
   worktree of the repo and no git repo at any depth: no `.git`, and no bare repo (`HEAD` beside
   `objects/` and `refs/`).
   `loopfactory-review-` is not among them: review-external leaves its report there for a
   person. A test checks every `mkdtemp` of the repo against the list.

Right before each removal it judges the leftover again from fresh facts: git status, hidden and
ignored files, submodules, the processes working in it, the reflog, the repo search, and the
newest file (one `find` walk per tree; one that fails or times out keeps the leftover). A worktree
is then removed at once by `git worktree remove`, which itself refuses changes. A temp dir is
moved aside to a free `.lf-trash-` sibling name, only while its path still holds the folder it
judged (same inode), so nothing that writes by path reaches it any more; it is looked at once
more and only then deleted. If that last look finds a reason to keep it, it moves back, unless
something took its old path meanwhile: then it stays aside and the report names where. An aside
left behind, by that or by a deletion that stopped halfway, is listed for a person and never
removed again. Nothing modified
in the last hour is removed, whatever `leftoverHours` says.

Removing a worktree takes the files in its ignored build-output folders with it (`node_modules`,
`dist`, `build`, `coverage`, `.cache`, `target`, `.turbo`, `.next`, `.nuxt`, `.svelte-kit`,
`.parcel-cache`, and `sweep.disposable`); any other ignored file keeps it. It prints each removal with its size and the total freed. Everything else is listed only,
for a person or the session to decide. A branch is never deleted; `loopfactory sweep`, which
asks GitHub, stays the tool for that.

## Consequences

- A session learns of an overloaded machine at its start and before every dispatch, without
  asking; on `ok` it pays nothing.
- The eval case `dispatch-machine-throttle` shows the change: with a machine that says
  `throttle` and one more agent, the base text dispatched both tasks at once; the new text asks
  the machine first and runs one agent at a time.
- The guard counts as a tool guard (`hooks/guards/`, [ADR 0005](0005-enforcement-check-and-rulesets.md)):
  its promise, the verdict and its text, is deterministic and unit-tested, including failing open.
- Every test of the harness makes its temp dirs under `lf-test-`, so leaked plain test dirs are
  cleaned. A leaked test dir that holds a git repo is listed for a person, never removed, because
  the rule cannot tell it from a real clone.
- A `bun test` run of the harness works in a temp root of its own, `lf-test-run-` (the preload in
  `bunfig.toml`, `src/machine/test-preload.ts`; per test file under `--parallel`), which its
  child processes inherit, and fails when a test leaves an entry under one of these prefixes in
  it; tests make theirs with `testTempDir`, which removes them after the test even when it
  fails. The root goes at the end, with whatever tools left in it, and on SIGINT or SIGTERM. A
  root a killed run left holds git fixtures, which `--clean` only lists, so the next run removes
  it instead: once its owner-pid marker is an hour old and that process is gone.

Up: [decisions](index.md).
