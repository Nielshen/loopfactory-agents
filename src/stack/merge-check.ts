/**
 * The merge-result check of `stack merge`: pull requests that each passed
 * `check` on their own base can still turn `main` red once merged, through a
 * file pushed past a size limit or a fixture pinned to the old `main`
 * (docs/lessons/2026-12-18-parallel-merges-collide.md). So when `main` has
 * moved past a PR's head (another PR merged since its base), the head is
 * merged into the current `origin/main` in a detached temp worktree and
 * `check` runs there before the squash merge, as a merge queue would. When
 * `main` moves again during the check, the check repeats on the new `main`,
 * at most `MAX_ROUNDS` times; after the last one `main` is fetched once more.
 *
 * Each check has one deadline for all its commands; at the deadline the
 * command's whole process group is killed. The temp worktree is removed on
 * every exit, on SIGINT and SIGTERM too; only a SIGKILL leaves it, and
 * `machine --leftovers --clean` and `git worktree prune` recover it.
 *
 * The check runs the PR's own code: call it only after the head's author
 * and pusher are trusted.
 */
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TIMED_OUT, withoutPrivateNames } from '../check/shared.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';
import { StackStop } from './merge-git.ts';

/** The commands `check` takes in a fresh worktree of a harness repo. */
export const DEFAULT_MERGE_CHECK: readonly (readonly string[])[] = [
  ['bun', 'install', '--frozen-lockfile'],
  ['bun', 'run', 'check'],
];
/** How long the check of one merge result may take, all its commands together. */
const CHECK_TIMEOUT_MS = 45 * 60_000;
/** How many merge results one PR may need before the run stops. */
const MAX_ROUNDS = 3;
/** The lines of a failed check's output the stop shows. */
const TAIL_LINES = 40;
const MAIN = 'main';
/**
 * The throwaway identity of the merge commit, never pushed: no signature and
 * no hooks, so only a real conflict can fail the merge.
 */
const IDENTITY = [
  '-c',
  'user.name=loopfactory stack merge',
  '-c',
  'user.email=stack-merge@localhost.invalid',
  '-c',
  'commit.gpgsign=false',
];
const SIGNALS = ['SIGINT', 'SIGTERM'] as const;

/**
 * Runs `commands` on `head` merged into `origin/main` when `main` has moved
 * past `head`; returns the `main` commit checked, or undefined when `main`
 * had not moved and nothing ran. A conflict or a red check stops the run.
 */
export async function checkMergeResult(
  request: MergeCheckRequest,
): Promise<string | undefined> {
  const { root, env, head, number } = request;
  let checked: string | undefined;
  for (let round = 0; ; round += 1) {
    await gitOk(root, env, ['fetch', '--quiet', 'origin', MAIN]);
    const main = await gitOk(root, env, [
      'rev-parse',
      `origin/${MAIN}^{commit}`,
    ]);
    if (main === checked) return checked;
    if (checked === undefined && (await holds(root, env, head, main)))
      return undefined;
    if (round === (request.maxRounds ?? MAX_ROUNDS))
      throw new StackStop(
        `${MAIN} moved during each of ${round} checks of the merge result of #${number}; nothing is merged. Run again when merges settle.`,
      );
    request.log(
      `stack merge: ${MAIN} moved past the base of #${number}; checking the merge result with ${main.slice(0, 12)}`,
    );
    await checkOne(request, main);
    checked = main;
  }
}

/** Merges `head` into `main` in a temp worktree and runs the check there. */
async function checkOne(
  request: MergeCheckRequest,
  main: string,
): Promise<void> {
  const { root, env, head, number } = request;
  const base = await mkdtemp(join(tmpdir(), 'loopfactory-merge-check-'));
  const dir = join(base, 'tree');
  const running: Running = {};
  // `finally` does not run when a signal ends the process: clean up here.
  const onSignal = (signal: (typeof SIGNALS)[number]): void => {
    if (running.child !== undefined) killGroup(running.child);
    Bun.spawnSync(['git', 'worktree', 'remove', '--force', dir], {
      cwd: root,
      env: withoutPrivateNames(env),
    });
    rmSync(base, { recursive: true, force: true });
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };
  for (const signal of SIGNALS) process.once(signal, onSignal);
  try {
    await gitOk(root, env, [
      'worktree',
      'add',
      '--quiet',
      '--detach',
      dir,
      main,
    ]);
    await mergeHead(dir, env, head, number, main);
    const deadline = Date.now() + (request.timeoutMs ?? CHECK_TIMEOUT_MS);
    for (const command of request.commands) {
      const ran = await runInGroup(command, dir, base, env, deadline, running);
      if (ran.code !== 0)
        throw new StackStop(
          [
            `${command.join(' ')} ${ran.code === TIMED_OUT ? 'timed out' : 'fails'} on #${number} merged into ${MAIN} (${main.slice(0, 12)}), though the PR alone passed: another merge collides with it. Nothing is merged.`,
            ...tail(ran.output).map((line) => `  ${line}`),
            `Merge ${MAIN} into the branch, fix it, push it for review, and run again.`,
          ].join('\n'),
        );
    }
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal);
    await git(['worktree', 'remove', '--force', dir], root, env);
    await rm(base, { recursive: true, force: true });
    await git(['worktree', 'prune'], root, env);
  }
}

/** Merges `head` in `dir`; a conflict and any other git failure stop, each named as what it is. */
async function mergeHead(
  dir: string,
  env: Env,
  head: string,
  number: number,
  main: string,
): Promise<void> {
  const merged = await git(
    [
      ...IDENTITY,
      'merge',
      '--quiet',
      '--no-ff',
      '--no-edit',
      '--no-verify',
      '-m',
      `Merge #${number} into ${MAIN} for the merge-result check`,
      head,
    ],
    dir,
    env,
  );
  if (merged.code === 0) return;
  const conflicted = await git(
    ['diff', '--name-only', '--diff-filter=U'],
    dir,
    env,
  );
  const files = conflicted.stdout.trim();
  throw new StackStop(
    files === ''
      ? `git merge of #${number} into ${MAIN} (${main.slice(0, 12)}) failed in the temp worktree:\n${(merged.stderr || merged.stdout).trim()}`
      : `#${number} conflicts with ${MAIN} (${main.slice(0, 12)}) in:\n${files
          .split('\n')
          .map((file) => `  ${file}`)
          .join(
            '\n',
          )}\nMerge ${MAIN} into its branch, push it for review, and run again.`,
  );
}

/**
 * Runs `command` in its own process group until `deadline`; at the deadline
 * the whole group is killed, so no grandchild outlives the worktree.
 */
async function runInGroup(
  command: readonly string[],
  cwd: string,
  base: string,
  env: Env,
  deadline: number,
  running: Running,
): Promise<{ code: number; output: string }> {
  const log = join(base, 'output');
  const child = Bun.spawn([...command], {
    cwd,
    env: withoutPrivateNames(env),
    detached: true,
    stdin: 'ignore',
    stdout: Bun.file(log),
    stderr: 'pipe',
  });
  running.child = child;
  const state = { timedOut: false };
  const timer = setTimeout(
    () => {
      state.timedOut = true;
      killGroup(child);
    },
    Math.max(0, deadline - Date.now()),
  );
  try {
    const [stderr, code] = await Promise.all([
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const stdout = await readFile(log, 'utf8').catch(() => '');
    return {
      code: state.timedOut ? TIMED_OUT : code,
      output: `${stdout}\n${stderr}`,
    };
  } finally {
    clearTimeout(timer);
    running.child = undefined;
  }
}

function killGroup(child: Bun.Subprocess): void {
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    // The group is gone already.
  }
}

/** Whether `head` already holds `main`: nothing merged since its base. */
async function holds(
  root: string,
  env: Env,
  head: string,
  main: string,
): Promise<boolean> {
  const result = await git(
    ['merge-base', '--is-ancestor', main, head],
    root,
    env,
  );
  if (result.code === 0) return true;
  if (result.code === 1) return false;
  throw new StackStop(
    `git merge-base --is-ancestor ${main} ${head} failed in ${root}:\n${result.stderr.trim()}`,
  );
}

async function gitOk(
  dir: string,
  env: Env,
  args: readonly string[],
): Promise<string> {
  const result = await git(args, dir, env);
  if (result.code !== 0)
    throw new StackStop(
      `git ${args.join(' ')} failed in ${dir}:\n${result.stderr.trim()}`,
    );
  return result.stdout.trim();
}

function tail(text: string): string[] {
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(-TAIL_LINES);
}

export interface MergeCheckRequest {
  /** The main checkout of the repo. */
  readonly root: string;
  readonly env: Env;
  /** The PR's head commit that is about to be merged. */
  readonly head: string;
  readonly number: number;
  /** The check, one command after another, run in the merge result. */
  readonly commands: readonly (readonly string[])[];
  readonly log: (line: string) => void;
  /** The deadline of one check; default `CHECK_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** How many merge results may be checked; default `MAX_ROUNDS`. */
  readonly maxRounds?: number;
}

/** The command running now, for the signal handler to kill. */
interface Running {
  child?: Bun.Subprocess | undefined;
}
