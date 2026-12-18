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

`--clean` removes only two kinds of leftover, both with no file changed for at least two hours.
The first is a clean worktree whose branch has commits of its own that are all in the default
branch, merged or squash-merged. The second is a temp dir the harness itself made that holds no
git repo (bare ones included) and that no process works in, as far as `lsof` shows. Right before
each removal it looks again. A temp dir is then moved aside to a `.lf-trash-` name, looked at once
more and only then deleted; one that cannot be put back, or whose deletion stops halfway, stays
under that name and is listed for you, never removed again. It never touches a worktree with
changes, with files marked `--skip-worktree` or `--assume-unchanged` (a sparse checkout marks
every file outside its cone so, so such a worktree is never removed), with submodules, or on a
branch without commits of its own, nor anything modified in the last hour, and it never deletes a
branch.

Removing a worktree deletes the files in its ignored build-output folders along with it: whatever
lies below a folder named `node_modules`, `dist`, `build`, `coverage`, `.cache`, `target`,
`.turbo`, `.next`, `.nuxt`, `.svelte-kit` or `.parcel-cache`, or a name listed under
`sweep.disposable` in `harness.config.ts`. Any other ignored file keeps the worktree on the list
for you. Keep notes out of those folders. Everything else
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
true` it refuses an `Agent` call on `stop` instead of warning. The full list is in the ADR.

A repo's own settings can weaken the guard: `LOOPFACTORY_MACHINE_GUARD=off` in the environment,
which a project's `.claude/settings.json` can set under `env`, silences it, and `machine` in
`harness.config.ts` can loosen the thresholds. Both are visible: at session start the guard shows
a one-line notice, and `loopfactory machine` prints a `note` line for each.

Up: [guides](index.md).
