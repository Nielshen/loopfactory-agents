/**
 * `loopfactory machine --leftovers --clean`: removes the leftovers judged
 * safe, each after a fresh judgement right before; a temp dir after a last
 * look at it moved aside (ADR 0015).
 */
import { lstat, rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Io } from '../check.ts';
import { processCwds } from '../sweep.ts';
import { git } from '../worktree.ts';
import {
  formatBytes,
  judgeWorktree,
  repoContext,
  tempBlocker,
  windowOf,
} from './leftovers.ts';
import type { Leftover, LeftoverOptions } from './leftovers.ts';
import { TRASH_PREFIX } from './temp-prefixes.ts';

/**
 * Removes the safe leftovers, each after a fresh judgement right before its
 * removal; prints each removal and the space freed. A leftover that changed
 * since is kept and named.
 */
export async function cleanLeftovers(
  leftovers: readonly Leftover[],
  options: LeftoverOptions,
  io: Io,
): Promise<CleanResult> {
  const result: CleanResult = {
    removed: [],
    kept: [],
    failed: [],
    freedBytes: 0,
  };
  for (const leftover of leftovers) {
    if (!leftover.safe) continue;
    const removal = await removeLeftover(leftover, options);
    if (removal.outcome === 'kept') {
      result.kept.push({ path: leftover.path, reason: removal.reason });
      io.log(`Kept ${leftover.path}: ${removal.reason}`);
      continue;
    }
    if (removal.outcome === 'failed') {
      result.failed.push({ path: leftover.path, reason: removal.reason });
      io.error(`machine: could not remove ${leftover.path}: ${removal.reason}`);
      continue;
    }
    result.removed.push({ path: leftover.path, bytes: leftover.bytes });
    result.freedBytes += leftover.bytes;
    io.log(`Removed ${leftover.path} (${formatBytes(leftover.bytes)})`);
  }
  io.log(`machine: freed ${formatBytes(result.freedBytes)}`);
  return result;
}

async function removeLeftover(
  leftover: Leftover,
  options: LeftoverOptions,
): Promise<Removal> {
  if (leftover.kind === 'worktree') return removeWorktree(leftover, options);
  if (leftover.kind === 'temp-dir')
    return removeTempDir(leftover.path, options);
  return { outcome: 'failed', reason: 'not a safe class' };
}

/**
 * Judges the worktree again from fresh facts and, if it is still safe,
 * removes it at once with `git worktree remove` without force, which itself
 * refuses a worktree with changes. Its branch stays.
 */
async function removeWorktree(
  leftover: Leftover,
  options: LeftoverOptions,
): Promise<Removal> {
  const now = { ...options, now: Date.now() };
  const repo = await repoContext(now);
  const entry = repo?.entries.find((each) => each.path === leftover.path);
  if (repo === undefined || entry === undefined)
    return { outcome: 'kept', reason: 'no longer a worktree of this repo' };
  const verdict = await judgeWorktree(entry, repo, now);
  if (verdict === undefined)
    return { outcome: 'kept', reason: 'git could not read it' };
  if (!verdict.safe) return { outcome: 'kept', reason: verdict.reason };
  const removed = await git(
    [
      '-c',
      'status.showUntrackedFiles=normal',
      'worktree',
      'remove',
      leftover.path,
    ],
    repo.root,
    options.env,
  );
  return removed.code === 0
    ? { outcome: 'removed', reason: '' }
    : { outcome: 'failed', reason: removed.stderr.trim() };
}

/**
 * Judges the temp dir again, moves it aside to a `.lf-trash-` sibling (only
 * onto a free name, and only while the path is still the folder judged),
 * judges the moved folder once more, which no writer by path reaches any
 * more, and only then deletes it. If the last look finds a reason to keep
 * it, it moves back, unless something took its old path meanwhile: then it
 * stays aside and the report says where.
 */
async function removeTempDir(
  path: string,
  options: LeftoverOptions,
): Promise<Removal> {
  const judged = await lstat(path).catch(() => undefined);
  if (judged === undefined) return { outcome: 'kept', reason: 'gone already' };
  const context = async (): Promise<Parameters<typeof tempBlocker>[1]> => ({
    repo: await repoContext({ ...options, now: Date.now() }),
    cwds: await processCwds(options.env),
    windowMs: windowOf(options),
  });
  const first = await tempBlocker(path, await context());
  if (first !== undefined) return { outcome: 'kept', reason: first };
  const aside = join(
    dirname(path),
    `${TRASH_PREFIX}${basename(path)}-${crypto.randomUUID()}`,
  );
  if (await exists(aside))
    return { outcome: 'kept', reason: `${aside} exists already` };
  const now = await lstat(path).catch(() => undefined);
  if (now?.ino !== judged.ino || now.dev !== judged.dev)
    return { outcome: 'kept', reason: 'replaced since it was judged' };
  try {
    await rename(path, aside);
  } catch (error) {
    return { outcome: 'failed', reason: message(error) };
  }
  const last = await tempBlocker(aside, await context());
  if (last !== undefined) {
    if (await exists(path))
      return {
        outcome: 'kept',
        reason: `${last}; its path was taken meanwhile, so it stays at ${aside}`,
      };
    const back = await rename(aside, path).then(
      () => '',
      (error: unknown) => `; it stays at ${aside} (${message(error)})`,
    );
    return { outcome: 'kept', reason: `${last}${back}` };
  }
  try {
    await rm(aside, { recursive: true });
    return { outcome: 'removed', reason: '' };
  } catch (error) {
    return {
      outcome: 'failed',
      reason: `${message(error)}; what is left stays at ${aside}, which later runs list but never remove: remove it by hand`,
    };
  }
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface CleanResult {
  readonly removed: { path: string; bytes: number }[];
  readonly kept: { path: string; reason: string }[];
  readonly failed: { path: string; reason: string }[];
  freedBytes: number;
}

interface Removal {
  readonly outcome: 'removed' | 'kept' | 'failed';
  readonly reason: string;
}
