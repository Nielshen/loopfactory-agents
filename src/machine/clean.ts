/**
 * `loopfactory machine --leftovers --clean`: removes the leftovers judged
 * safe, each after a fresh judgement and a last look at it moved aside
 * (ADR 0015).
 */
import { rename, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Io } from '../check.ts';
import { processCwds } from '../sweep.ts';
import { DISPOSABLE, unsafeIgnored } from '../sweep/judge.ts';
import { git, mainCheckout } from '../worktree.ts';
import {
  BUILD_DIRS,
  HIDDEN,
  formatBytes,
  hasHiddenFiles,
  judgeWorktree,
  modifiedWithin,
  repoContext,
  tempBlocker,
  windowOf,
} from './leftovers.ts';
import type { Leftover, LeftoverOptions } from './leftovers.ts';
import { TRASH_PREFIX } from './temp-prefixes.ts';

/**
 * Removes the safe leftovers, each after a fresh judgement; prints each
 * removal and the space freed. A leftover that changed since is kept and
 * named.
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
    const blocker = await stillSafe(leftover, options);
    if (blocker !== undefined) {
      result.kept.push({ path: leftover.path, reason: blocker });
      io.log(`Kept ${leftover.path}: ${blocker}`);
      continue;
    }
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

/** Why a safe leftover must stay after all, undefined when it may go. */
async function stillSafe(
  leftover: Leftover,
  options: LeftoverOptions,
): Promise<string | undefined> {
  const now = { ...options, now: Date.now() };
  const repo = await repoContext(now);
  if (leftover.kind === 'temp-dir')
    return tempBlocker(leftover.path, {
      repo,
      cwds: await processCwds(options.env),
      windowMs: windowOf(options),
    });
  if (leftover.kind !== 'worktree') return 'not a safe class';
  const entry = repo?.entries.find((each) => each.path === leftover.path);
  if (repo === undefined || entry === undefined)
    return 'no longer a worktree of this repo';
  const verdict = await judgeWorktree(entry, repo, now);
  if (verdict === undefined) return 'git could not read it';
  return verdict.safe ? undefined : verdict.reason;
}

/**
 * Moves the leftover aside first (a `.lf-trash-` sibling), looks once more
 * at the moved folder, and only then deletes it; a leftover that changed is
 * moved back and kept. The aside name keeps every later writer by path out.
 */
async function removeLeftover(
  leftover: Leftover,
  options: LeftoverOptions,
): Promise<Removal> {
  const aside = join(
    dirname(leftover.path),
    `${TRASH_PREFIX}${basename(leftover.path)}-${crypto.randomUUID().slice(0, 8)}`,
  );
  if (leftover.kind === 'worktree')
    return removeWorktree(leftover.path, aside, options);
  if (leftover.kind !== 'temp-dir')
    return { outcome: 'failed', reason: 'not a safe class' };
  try {
    await rename(leftover.path, aside);
  } catch (error) {
    return { outcome: 'failed', reason: message(error) };
  }
  const blocker = await tempBlocker(aside, {
    repo: undefined,
    cwds: await processCwds(options.env),
    windowMs: windowOf(options),
  });
  if (blocker !== undefined) {
    const back = await rename(aside, leftover.path).then(
      () => '',
      () => `; it stays at ${aside}`,
    );
    return { outcome: 'kept', reason: `${blocker}${back}` };
  }
  try {
    await rm(aside, { recursive: true });
    return { outcome: 'removed', reason: '' };
  } catch (error) {
    return { outcome: 'failed', reason: message(error) };
  }
}

async function removeWorktree(
  path: string,
  aside: string,
  options: LeftoverOptions,
): Promise<Removal> {
  const root = await mainCheckout(options.cwd, options.env);
  if (root === undefined)
    return { outcome: 'failed', reason: 'not in a git repo' };
  const moved = await git(['worktree', 'move', path, aside], root, options.env);
  if (moved.code !== 0)
    return { outcome: 'failed', reason: moved.stderr.trim() };
  const blocker = await movedWorktreeBlocker(aside, options);
  if (blocker !== undefined) {
    const back = await git(
      ['worktree', 'move', aside, path],
      root,
      options.env,
    );
    return {
      outcome: 'kept',
      reason: back.code === 0 ? blocker : `${blocker}; it stays at ${aside}`,
    };
  }
  const removed = await git(['worktree', 'remove', aside], root, options.env);
  return removed.code === 0
    ? { outcome: 'removed', reason: '' }
    : { outcome: 'failed', reason: removed.stderr.trim() };
}

/**
 * The last look at a worktree moved aside: a process in it, changes, hidden
 * files, ignored files beyond build output, a file changed in the window.
 */
async function movedWorktreeBlocker(
  path: string,
  options: LeftoverOptions,
): Promise<string | undefined> {
  const cwds = await processCwds(options.env);
  if (cwds.some((cwd) => cwd === path || cwd.startsWith(`${path}/`)))
    return 'in use';
  const status = await git(
    ['--no-optional-locks', 'status', '--porcelain', '-z', '--ignored'],
    path,
    options.env,
  );
  if (status.code !== 0) return 'git status failed';
  const records = status.stdout.split('\0').filter((record) => record !== '');
  if (records.some((record) => !record.startsWith('!! ')))
    return 'uncommitted changes';
  const ignored = unsafeIgnored(
    records
      .map((record) => record.slice(3))
      .filter((_, at) => records[at]?.startsWith('!! ')),
    [...DISPOSABLE, ...BUILD_DIRS, ...options.disposable],
  );
  if (ignored.length > 0)
    return `holds ignored files: ${ignored.slice(0, 3).join(', ')}`;
  if (await hasHiddenFiles(path, options.env)) return HIDDEN;
  const touched = await modifiedWithin(path, windowOf(options));
  return touched === false ? undefined : 'modified within the idle window';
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
