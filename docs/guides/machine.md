---
type: guide
title: Keep the machine in view
description: How a session that runs agents in parallel reads the machine's verdict, what the guard hook tells it, and how to clean up what agents leave behind.
---

# Keep the machine in view

Parallel agents share one machine. Too many at once and tests time out; finished agents leave
worktrees, build folders and temp files that fill the disk. The decision behind this is
[ADR 0015](../decisions/0015-machine-guard.md).

## Before each wave

```sh
loopfactory machine
```

It prints load against the cores, memory pressure, free disk and the running `claude`, `bun
test`, `cargo` and `rustc` processes, and starts with the verdict:

- `ok`: up to three agents at once, as `parallel-dispatch` says.
- `throttle`: start at most the number it names, which can be 0 when one more agent would tip the
  machine into `stop`.
- `stop`: start none. Let the running agents finish, clean up, and ask again.

`--json` prints the same as data. `stop` exits 1, so `loopfactory machine && …` holds a script
back.

You rarely need to ask: the plugin's machine guard runs the same check at session start and before
every `Agent` call and tells the session on `throttle` and `stop`. It stays silent on `ok`.

## Clean up

```sh
loopfactory machine --leftovers                    # list candidates with sizes
loopfactory machine --leftovers --clean            # remove the safe ones
loopfactory machine --leftovers --scratch <dir>    # also large entries of a scratchpad
```

`--clean` removes only two kinds of leftover, both idle at least two hours. The first is a clean
worktree whose branch has commits of its own that are all in the default branch, merged or
squash-merged. The second is a temp dir the harness itself made that holds no git repo. Before
each removal it looks again. It never touches a worktree with changes, a branch without commits
of its own, or anything modified in the last hour, and it never deletes a branch. Everything else
in the list is yours to decide: a branch gone on the remote with commits not in the default
branch, worktrees idle a week, folders that are no longer worktrees, `target` and other build
folders, a temp dir holding a repo, and large scratch files. Names it does not know are left out.
Run it after merges and whenever the verdict is not `ok`. `--json` prints the list, and with
`--clean` the removals, as data.

## Settings

The thresholds live under `machine` in `harness.config.ts`:

```ts
export default {
  machine: {
    stopLoadPerCore: 2,
    throttleLoadPerCore: 1,
    stopFreeDiskGb: 20,
    throttleFreeDiskGb: 40,
    leftoverHours: 2,
    block: false,
  },
};
```

The guard reads the top-level `machine` section as plain `key: value` pairs, without running the
file. Keep the values literal: a computed value, a spread or a nested object makes the guard fall
back to the defaults while `loopfactory machine`, which runs the file, uses yours. With `block:
true` it refuses an `Agent` call on `stop` instead of warning. `LOOPFACTORY_MACHINE_GUARD=off`
silences it. The full list is in the ADR.

Up: [guides](index.md).
