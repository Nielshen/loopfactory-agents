/**
 * `loopfactory sweep`: lists the git worktrees whose PR is merged or closed,
 * or that sat idle and pushed, and with `--apply` removes them.
 *
 *   loopfactory sweep [--apply] [--idle-days <n>]
 *
 * It never removes a dirty, locked, in-use or unpushed worktree, nor one
 * holding ignored files beyond build output (`DISPOSABLE` plus
 * `sweep.disposable` in `harness.config.ts`), and never forces a removal. A
 * removed worktree's local branch is deleted only when its PR is merged at
 * exactly that commit, never `main` or `master`; the line printed says how
 * to restore it. "In use" is seen through the working directories of running
 * processes (`lsof`), so a session editing a worktree by absolute path from
 * elsewhere is invisible: the dirty check and an hour's grace after a merge
 * protect it.
 *
 * Exit codes: 0 done; 1 a removal failed, or `--apply` without the PR list;
 * 2 usage error.
 */
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Io } from './check.ts';
import { exec, isRecord } from './check/shared.ts';
import { readHarnessConfig } from './harness-config.ts';
import {
  DISPOSABLE,
  inUseWorktrees,
  judgeWorktree,
  mergedBranch,
  parseCwds,
  parseWorktreeList,
  unsafeIgnored,
} from './sweep/judge.ts';
import type {
  PullRequest,
  Verdict,
  Worktree,
  WorktreeEntry,
} from './sweep/judge.ts';
import { git, mainCheckout } from './worktree.ts';
import type { Env } from './worktree.ts';

const USAGE = 'usage: loopfactory sweep [--apply] [--idle-days <n>]';
const GRACE_HOURS = 1;
const DEFAULT_IDLE_DAYS = 7;
const MS_PER_SECOND = 1000;

export async function sweep(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
  now = Date.now(),
): Promise<number> {
  const options = parseSweepArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const root = await mainCheckout(cwd, env);
  if (root === undefined) {
    io.error(`sweep: ${cwd} is not in a git repo`);
    return 1;
  }
  const disposable = [
    ...DISPOSABLE,
    ...(await readHarnessConfig(root)).sweepDisposable,
  ];
  const listed = await git(['worktree', 'list', '--porcelain'], root, env);
  const entries = parseWorktreeList(listed.stdout);
  const prs = await pullRequests(
    entries.flatMap((entry) =>
      entry.main || entry.branch === undefined ? [] : [entry.branch],
    ),
    root,
    env,
  );
  const inUse = inUseWorktrees(
    await processCwds(env),
    entries.map((entry) => entry.path),
  );
  const rows: Row[] = [];
  for (const entry of entries) {
    const worktree = entry.main
      ? undefined
      : await inspect(entry, disposable, env).catch(() => undefined);
    const verdict: Verdict = entry.main
      ? { action: 'keep', reason: 'main checkout' }
      : worktree === undefined
        ? { action: 'review', reason: 'git failed' }
        : judgeWorktree(
            worktree,
            typeof prs === 'string' ? [] : prs,
            inUse.has(entry.path),
            { now, idleDays: options.idleDays, graceHours: GRACE_HOURS },
          );
    rows.push({ entry, verdict });
  }
  for (const { entry, verdict } of rows)
    io.log(
      `${verdict.action.padEnd(6)}  ${entry.path}  ${entry.branch ?? '(detached)'}  ${verdict.reason}`,
    );
  if (typeof prs === 'string')
    io.error(`sweep: no PR list (${prs}): only idle worktrees are judged`);
  if (!options.apply) {
    if (rows.some((row) => row.verdict.action === 'remove'))
      io.log('sweep: nothing changed; run with --apply to remove');
    return 0;
  }
  if (typeof prs === 'string') {
    io.error('sweep: not applying without the PR list');
    return 1;
  }
  let ok = true;
  for (const { entry, verdict } of rows) {
    if (verdict.action !== 'remove') continue;
    const removed = await git(
      [
        '-c',
        'status.showUntrackedFiles=normal',
        'worktree',
        'remove',
        entry.path,
      ],
      root,
      env,
    );
    if (removed.code !== 0) {
      io.error(
        `sweep: could not remove ${entry.path}: ${removed.stderr.trim()}`,
      );
      ok = false;
      continue;
    }
    io.log(`Removed ${entry.path}`);
    if (!(await deleteBranch(entry, prs, root, env, io))) ok = false;
  }
  return ok ? 0 : 1;
}

export function parseSweepArgs(args: readonly string[]): SweepArgs | undefined {
  let apply = false;
  let idleDays = DEFAULT_IDLE_DAYS;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--apply') apply = true;
    else if (arg === '--idle-days' && /^\d+$/.test(args[index + 1] ?? '')) {
      idleDays = Number(args[index + 1]);
      index += 1;
    } else return undefined;
  }
  return { apply, idleDays };
}

/** The facts `judgeWorktree` needs of one worktree, read through git. */
export async function inspect(
  entry: WorktreeEntry,
  disposable: readonly string[],
  env: Env,
): Promise<Worktree> {
  const run = async (args: readonly string[]): Promise<string> => {
    const result = await git(args, entry.path, env);
    if (result.code !== 0)
      throw new Error(`git ${args.join(' ')}: ${result.stderr.trim()}`);
    return result.stdout;
  };
  const [status, remote, time, gitDir] = await Promise.all([
    // An explicit mode: `status.showUntrackedFiles=no` in any config would
    // hide untracked and ignored files, and the worktree would look clean.
    run([
      '--no-optional-locks',
      'status',
      '--porcelain',
      '-z',
      '--ignored',
      '--untracked-files=normal',
    ]),
    run(['branch', '-r', '--contains', 'HEAD']),
    run(['log', '-1', '--format=%ct', 'HEAD']),
    run(['rev-parse', '--absolute-git-dir']),
  ]);
  const records = status.split('\0').filter((record) => record !== '');
  const ignored = records
    .filter((record) => record.startsWith('!! '))
    .map((record) => record.slice(3));
  const dir = gitDir.trim();
  return {
    ...entry,
    dirty: records.some((record) => !record.startsWith('!! ')),
    pushed: remote.trim() !== '',
    lastActive: Math.max(
      Number(time.trim()) * MS_PER_SECOND || 0,
      await mtime(join(dir, 'index')),
      await mtime(join(dir, 'logs', 'HEAD')),
    ),
    ignored: unsafeIgnored(ignored, disposable),
  };
}

/**
 * The PRs of each branch (any state) through `gh`, asked branch by branch so
 * no PR falls past a list limit; the reason as a string when `gh` fails.
 */
async function pullRequests(
  branches: readonly string[],
  root: string,
  env: Env,
): Promise<PullRequest[] | string> {
  const prs: PullRequest[] = [];
  for (const branch of new Set(branches)) {
    const listed = await exec(
      [
        'gh',
        'pr',
        'list',
        '--head',
        branch,
        '--state',
        'all',
        '--json',
        'number,headRefName,headRefOid,state',
      ],
      { cwd: root, env },
    );
    if (listed.code !== 0)
      return listed.stderr.trim() || `gh exited ${listed.code}`;
    const parsed: unknown = JSON.parse(listed.stdout);
    if (!Array.isArray(parsed) || !parsed.every(isPullRequest))
      return 'gh returned an unexpected PR list';
    prs.push(...parsed);
  }
  return prs;
}

/** The working directories of running processes; empty without `lsof`. */
export async function processCwds(env: Env): Promise<string[]> {
  const listed = await exec(['lsof', '-a', '-d', 'cwd', '-Fn'], {
    cwd: '/',
    env,
  });
  return parseCwds(listed.stdout);
}

/**
 * Deletes the removed worktree's branch when `mergedBranch` allows it, and
 * only while the branch still points at the merged commit (compare and
 * delete).
 */
async function deleteBranch(
  entry: WorktreeEntry,
  prs: readonly PullRequest[],
  root: string,
  env: Env,
  io: Io,
): Promise<boolean> {
  const branch = mergedBranch(entry, prs);
  if (branch === undefined) return true;
  const deleted = await git(
    ['update-ref', '-d', `refs/heads/${branch}`, entry.head],
    root,
    env,
  );
  if (deleted.code === 0) {
    io.log(
      `Deleted branch ${branch} (was ${entry.head}; \`git branch ${branch} ${entry.head}\` restores it)`,
    );
    return true;
  }
  io.error(`sweep: kept branch ${branch}: ${deleted.stderr.trim()}`);
  return false;
}

function isPullRequest(value: unknown): value is PullRequest {
  return (
    isRecord(value) &&
    typeof value.number === 'number' &&
    typeof value.headRefName === 'string' &&
    typeof value.headRefOid === 'string' &&
    (value.state === 'OPEN' ||
      value.state === 'MERGED' ||
      value.state === 'CLOSED')
  );
}

async function mtime(path: string): Promise<number> {
  return stat(path).then(
    (info) => info.mtimeMs,
    () => 0,
  );
}

interface SweepArgs {
  readonly apply: boolean;
  readonly idleDays: number;
}

interface Row {
  readonly entry: WorktreeEntry;
  readonly verdict: Verdict;
}
