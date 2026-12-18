---
type: decision
title: The dispatching session watches the machine
status: accepted
date: 2026-12-18
---

# 0015. The dispatching session watches the machine

## Context

The main session dispatches agents in parallel, and each agent runs tests, builds and its own
worktree. On a 14-core laptop the load reached 120, 24 git worktrees and 19 GB of scratch files
were left behind, tests timed out, and the session did not notice in time. The cap of three agents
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
  | `loadPerAgent` | 4 | the load one agent adds: on a load `throttle`, the safe count is the headroom to the `stop` load divided by it |
  | `maxAgents` | 3 | agents at once on `ok`; `throttle` allows at least 1 and at most one less |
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
  true`. It reads `machine` from `harness.config.ts` as text, never imports it, gives up after
  250 ms, and fails open: any error is silence. Measured at 70 to 80 ms per call at a load of 117
  on 14 cores.
- **`loopfactory machine --leftovers`** lists cleanup candidates with their sizes: worktrees of the
  repo whose branch is merged into the default branch (and was pushed to a branch of its own) or
  gone on the remote; clean worktrees idle a week; folders beside the worktrees that git no longer
  knows; build folders (`target`, `.turbo`, `.next` and similar) idle `leftoverHours`; the
  harness's own temp dirs (`lf-`, `loopfactory-` in the OS temp dir); and, with `--scratch
  <dir>`, entries of a session scratchpad of 100 MB or more.

## Safety rules for automatic deletion

`--clean` removes two classes and nothing else:

1. A worktree that is clean (no change to a tracked file, no untracked file), not locked, not the
   working directory of a running process, holds no ignored files beyond build output, whose
   branch is merged or gone, and that was idle `leftoverHours`. It is removed by `git worktree
   remove` without force, so git refuses anything unclean, and its branch stays: `git worktree
   add <path> <branch>` brings it back.
2. A temp dir of the harness itself, owned by the user, idle `leftoverHours`.

Before each removal it looks again: `git status` for a worktree, and `find -mmin -60` over the
whole folder for both, so nothing modified in the last hour is removed, whatever `leftoverHours`
says. It prints each removal with its size and the total freed. Everything else is listed only,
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
- The test temp dirs of the harness use many prefixes; only `lf-` and `loopfactory-` are cleaned
  automatically. New tests should use `lf-`.

Up: [decisions](index.md).
