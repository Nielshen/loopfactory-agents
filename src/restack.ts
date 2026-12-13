/**
 * `loopfactory stack restack` (docs/plan/planning.md, section 8): carries a
 * change up a stack by merging each branch into the one above it, never by
 * rebase.
 *
 *   loopfactory stack restack <slug> [--push]
 *   loopfactory stack restack <bottom> <next> … <top> [--push]
 *
 * With a slug, the pairs come from the stack `stack init` recorded: each
 * stacked task takes in the branch it stacks on, lower tasks first. With
 * branch names, each takes in the one before it. Every merge runs in the
 * worktree that has the upper branch checked out (it must be clean and not
 * pinned elsewhere), as the agent of `harness.config.ts` with the human as
 * co-author. The first conflict stops the run with the merge left in
 * progress; a run again picks up there.
 *
 * A branch needs a push when it is ahead of its remote-tracking branch or
 * was never pushed. `--push` pushes those with a plain `git push`, never
 * forced; otherwise the push commands are printed.
 *
 * Exit codes: 0 done; 1 a stop (conflict, missing worktree, failed push);
 * 2 usage error.
 */
import type { Io } from './check.ts';
import { readHarnessConfig } from './harness-config.ts';
import { SLUG } from './plan.ts';
import { readStackRecord } from './stack.ts';
import {
  StackStop,
  listWorktrees,
  mergeIdentity,
  mergeInto,
  worktreeOf,
} from './stack/merge-git.ts';
import { git, mainCheckout } from './worktree.ts';
import type { Env } from './worktree.ts';

const USAGE =
  'usage: loopfactory stack restack <slug | bottom next … top> [--push]';

export async function restack(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const options = parseRestackArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    const root = await mainCheckout(cwd, env);
    if (root === undefined) throw new StackStop(`${cwd} is not in a git repo`);
    const pairs = await restackPairs(options.targets, cwd, env);
    const config = await readHarnessConfig(root);
    const worktrees = await listWorktrees(root, env);
    const changed = new Set<string>();
    for (const pair of pairs) {
      const dir = await worktreeOf(pair.upper, worktrees, env);
      const merged = await mergeInto({
        dir,
        env,
        ref: pair.lower,
        message: `Merge branch '${pair.lower}' into ${pair.upper}`,
        identity: await mergeIdentity(config.agent, dir, env),
      });
      io.log(
        `${pair.upper}: ${merged ? 'merged' : 'up to date with'} ${pair.lower}`,
      );
      if (merged) changed.add(pair.upper);
    }
    const branches = [
      ...new Set(pairs.flatMap((pair) => [pair.lower, pair.upper])),
    ];
    return await push(branches, changed, options.push, root, env, io);
  } catch (error) {
    if (!(error instanceof StackStop)) throw error;
    io.error(`stack restack: ${error.message}`);
    return 1;
  }
}

export function parseRestackArgs(
  args: readonly string[],
): RestackOptions | undefined {
  const targets = args.filter((arg) => arg !== '--push');
  if (targets.length === 0 || targets.some((arg) => arg.startsWith('-')))
    return undefined;
  if (new Set(targets).size !== targets.length) return undefined;
  return { targets, push: targets.length < args.length };
}

/**
 * The merges to make, lower branch into upper, in order: from the stack
 * record for one slug, else the chain of the named branches.
 */
async function restackPairs(
  targets: readonly string[],
  cwd: string,
  env: Env,
): Promise<Pair[]> {
  const [only] = targets;
  if (targets.length === 1 && only !== undefined && SLUG.test(only)) {
    const record = await readStackRecord(cwd, only, env);
    if (record !== undefined)
      return record.tasks
        .filter((task) => task.stacked)
        .map((task) => ({ lower: task.base, upper: task.branch }));
  }
  if (targets.length < 2)
    throw new StackStop(
      `no stack ${targets.join('')}: name a recorded stack or at least two branches, bottom first`,
    );
  for (const branch of targets) {
    const known = await git(
      ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`],
      cwd,
      env,
    );
    if (known.code !== 0)
      throw new StackStop(`${branch} does not exist as a local branch`);
  }
  return targets.slice(1).map((upper, index) => ({
    lower: targets[index] ?? '',
    upper,
  }));
}

/** Pushes (or prints) every branch that needs it; never forced. */
async function push(
  branches: readonly string[],
  changed: ReadonlySet<string>,
  apply: boolean,
  root: string,
  env: Env,
  io: Io,
): Promise<number> {
  const pending: { remote: string; branch: string }[] = [];
  for (const branch of branches) {
    const remote =
      (
        await git(['config', `branch.${branch}.remote`], root, env)
      ).stdout.trim() || 'origin';
    if (await needsPush(remote, branch, changed, root, env))
      pending.push({ remote, branch });
  }
  for (const [index, { remote, branch }] of pending.entries()) {
    if (!apply) {
      io.log(`git push ${remote} ${branch}`);
      continue;
    }
    const pushed = await git(['push', remote, branch], root, env);
    if (pushed.code !== 0) {
      const left = pending
        .slice(index)
        .map((entry) => `  git push ${entry.remote} ${entry.branch}`);
      throw new StackStop(
        [
          `git push ${remote} ${branch} failed:`,
          pushed.stderr.trim(),
          'Not pushed yet:',
          ...left,
        ].join('\n'),
      );
    }
    io.log(`${branch}: pushed to ${remote}`);
  }
  if (changed.size === 0 && pending.length === 0)
    io.log('stack restack: every branch is up to date');
  return 0;
}

async function needsPush(
  remote: string,
  branch: string,
  changed: ReadonlySet<string>,
  root: string,
  env: Env,
): Promise<boolean> {
  const tracking = `refs/remotes/${remote}/${branch}`;
  const known = await git(
    ['show-ref', '--verify', '--quiet', tracking],
    root,
    env,
  );
  if (known.code === 0) {
    const ahead = await git(
      ['rev-list', '--count', `${tracking}..refs/heads/${branch}`],
      root,
      env,
    );
    return ahead.stdout.trim() !== '0';
  }
  const url = await git(['remote', 'get-url', remote], root, env);
  return url.code === 0 || changed.has(branch);
}

interface RestackOptions {
  readonly targets: readonly string[];
  readonly push: boolean;
}

interface Pair {
  readonly lower: string;
  readonly upper: string;
}
