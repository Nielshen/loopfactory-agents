/**
 * The merge-result check of `stack merge`: pull requests that each passed
 * `check` on their own base can still turn `main` red once merged, through a
 * file pushed past a size limit or a fixture pinned to the old `main`
 * (docs/lessons/2026-12-18-parallel-merges-collide.md). So when `main` has
 * moved past a PR's head (another PR merged since its base), the head is
 * merged into the current `origin/main` in a detached temp worktree and
 * `check` runs there before the squash merge, as a merge queue would. When
 * `main` moves again during the check, the check repeats on the new `main`,
 * up to `MAX_ROUNDS` times.
 *
 * The check runs the PR's own code: call it only after the head's author
 * and pusher are trusted.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';
import { StackStop } from './merge-git.ts';

/** The commands `check` takes in a fresh worktree of a harness repo. */
export const DEFAULT_MERGE_CHECK: readonly (readonly string[])[] = [
  ['bun', 'install', '--frozen-lockfile'],
  ['bun', 'run', 'check'],
];
/** How long the whole check of one merge result may take. */
const CHECK_TIMEOUT_MS = 45 * 60_000;
/** How often `main` may move during a check before the run stops. */
const MAX_ROUNDS = 3;
/** The lines of a failed check's output the stop shows. */
const TAIL_LINES = 40;
const MAIN = 'main';
/** The throwaway identity of the merge commit; it is never pushed. */
const IDENTITY = [
  '-c',
  'user.name=loopfactory stack merge',
  '-c',
  'user.email=stack-merge@localhost.invalid',
];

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
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    await gitOk(root, env, ['fetch', '--quiet', 'origin', MAIN]);
    const main = await gitOk(root, env, [
      'rev-parse',
      `origin/${MAIN}^{commit}`,
    ]);
    if (main === checked) return checked;
    if (checked === undefined && (await holds(root, env, head, main)))
      return undefined;
    request.log(
      `stack merge: ${MAIN} moved past the base of #${number}; checking the merge result with ${main.slice(0, 12)}`,
    );
    await checkOne(request, main);
    checked = main;
  }
  throw new StackStop(
    `${MAIN} kept moving while the merge result of #${number} was checked; run again when merges settle`,
  );
}

/** Merges `head` into `main` in a temp worktree and runs the check there. */
async function checkOne(
  request: MergeCheckRequest,
  main: string,
): Promise<void> {
  const { root, env, head, number } = request;
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-merge-check-'));
  try {
    await gitOk(root, env, [
      'worktree',
      'add',
      '--quiet',
      '--detach',
      dir,
      main,
    ]);
    const merged = await git(
      [
        ...IDENTITY,
        'merge',
        '--quiet',
        '--no-ff',
        '--no-edit',
        '-m',
        `Merge #${number} into ${MAIN} for the merge-result check`,
        head,
      ],
      dir,
      env,
    );
    if (merged.code !== 0)
      throw new StackStop(
        `#${number} does not merge cleanly into ${MAIN} (${main.slice(0, 12)}); merge ${MAIN} into its branch, push it for review, and run again:\n${(merged.stdout + merged.stderr).trim()}`,
      );
    for (const command of request.commands) {
      const ran = await exec(command, {
        cwd: dir,
        env,
        timeoutMs: CHECK_TIMEOUT_MS,
      });
      if (ran.code !== 0)
        throw new StackStop(
          [
            `${command.join(' ')} fails on #${number} merged into ${MAIN} (${main.slice(0, 12)}), though the PR alone passed: another merge collides with it. Nothing is merged.`,
            ...tail(`${ran.stdout}\n${ran.stderr}`).map((line) => `  ${line}`),
            `Merge ${MAIN} into the branch, fix it, push it for review, and run again.`,
          ].join('\n'),
        );
    }
  } finally {
    await git(['worktree', 'remove', '--force', dir], root, env);
    await rm(dir, { recursive: true, force: true });
    await git(['worktree', 'prune'], root, env);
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
}
