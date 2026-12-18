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
- `throttle`: start at most the number it names.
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

`--clean` removes only clean worktrees whose branch is merged or gone on the remote, and the
harness's own temp dirs, both idle at least two hours. It never touches a worktree with changes or
anything modified in the last hour, and never deletes a branch. Everything else in the list
(worktrees idle a week, folders that are no longer worktrees, `target` and other build folders,
large scratch files) is yours to decide. Run it after merges and whenever the verdict is not `ok`.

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

The guard reads these as plain `key: value` pairs, without running the file; keep them literal.
With `block: true` it refuses an `Agent` call on `stop` instead of warning. The full list is in
the ADR.

Up: [guides](index.md).
