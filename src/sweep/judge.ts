/**
 * Pure decisions for `loopfactory sweep`: which worktrees to remove and
 * which local branches go with them. The verb gathers the facts; nothing
 * here touches the system.
 */
import type { Field, PullRequest } from '../host/code-host.ts';

/** What `sweep` reads of a PR. */
export const SWEPT = [
  'number',
  'headRefName',
  'headRefOid',
  'state',
] as const satisfies readonly Field[];

/** Ignored directories a removal may delete: build output and caches. */
export const DISPOSABLE = [
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.cache',
];

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PROTECTED_BRANCHES = new Set(['main', 'master']);

/** `git worktree list --porcelain`; bare entries are skipped. */
export function parseWorktreeList(porcelain: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let first = true;
  for (const block of porcelain.split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((line) => line.length > 0);
    const pathLine = lines.find((line) => line.startsWith('worktree '));
    if (pathLine === undefined) continue;
    const isMain = first;
    first = false;
    if (lines.includes('bare')) continue;
    const branchLine = lines.find((line) => line.startsWith('branch '));
    entries.push({
      path: pathLine.slice('worktree '.length),
      head: lines.find((line) => line.startsWith('HEAD '))?.slice(5) ?? '',
      branch: branchLine?.slice('branch refs/heads/'.length),
      locked: lines.some(
        (line) => line === 'locked' || line.startsWith('locked '),
      ),
      main: isMain,
    });
  }
  return entries;
}

/**
 * `lsof -a -d cwd -Fn` output (`p<pid>` then `n<path>` lines) → the working
 * directories of running processes.
 */
export function parseCwds(lsof: string): string[] {
  return lsof
    .split('\n')
    .filter((line) => line.startsWith('n/'))
    .map((line) => line.slice(1));
}

/** The worktree paths some process works in (its cwd at or below it). */
export function inUseWorktrees(
  cwds: readonly string[],
  paths: readonly string[],
): Set<string> {
  const inUse = new Set<string>();
  for (const cwd of cwds) {
    const owner = ownerOf(cwd, paths);
    if (owner !== undefined) inUse.add(owner);
  }
  return inUse;
}

/** The deepest path that is `cwd` or contains it. */
function ownerOf(cwd: string, paths: readonly string[]): string | undefined {
  let owner: string | undefined;
  for (const path of paths) {
    if (cwd !== path && !cwd.startsWith(`${path}/`)) continue;
    if (owner === undefined || path.length > owner.length) owner = path;
  }
  return owner;
}

/**
 * Ignored paths (as `git status --ignored` lists them, directories ending
 * in `/`) that a removal would delete and that are not disposable.
 */
export function unsafeIgnored(
  paths: readonly string[],
  disposable: readonly string[],
): string[] {
  const names = new Set(disposable);
  return paths.filter(
    (path) =>
      !path
        .split('/')
        .slice(0, -1)
        .some((segment) => names.has(segment)),
  );
}

/**
 * The verdict for one worktree; first match wins. Ignored files that are not
 * build output only turn a removal into a review.
 */
export function judgeWorktree(
  worktree: Worktree,
  prs: readonly SweptPullRequest[],
  inUse: boolean,
  options: SweepOptions,
): Verdict {
  const verdict = judgeClean(worktree, prs, inUse, options);
  if (verdict.action !== 'remove' || worktree.ignored.length === 0)
    return verdict;
  const shown = worktree.ignored.slice(0, 3).join(', ');
  return {
    action: 'review',
    reason: `ignored files: ${shown}${worktree.ignored.length > 3 ? '…' : ''}`,
  };
}

/**
 * The local branch to delete with a removed worktree: only when the branch's
 * newest PR is merged and the worktree's HEAD is exactly that PR's head, so
 * no commit is lost (a squash merge leaves the branch unmerged in git's
 * eyes). Never `main` or `master`.
 */
export function mergedBranch(
  entry: WorktreeEntry,
  prs: readonly SweptPullRequest[],
): string | undefined {
  if (
    entry.main ||
    entry.branch === undefined ||
    PROTECTED_BRANCHES.has(entry.branch)
  )
    return undefined;
  const pr = newestPr(entry.branch, prs);
  if (pr?.state !== 'MERGED' || pr.headRefOid !== entry.head) return undefined;
  return entry.branch;
}

function judgeClean(
  worktree: Worktree,
  prs: readonly SweptPullRequest[],
  inUse: boolean,
  options: SweepOptions,
): Verdict {
  if (worktree.main) return { action: 'keep', reason: 'main checkout' };
  if (worktree.locked) return { action: 'keep', reason: 'locked' };
  if (inUse) return { action: 'keep', reason: 'in use' };
  if (worktree.dirty)
    return { action: 'review', reason: 'uncommitted changes' };
  const idle = options.now - worktree.lastActive;
  const pr = newestPr(worktree.branch, prs);
  if (pr !== undefined) {
    const label = `PR #${pr.number}`;
    if (pr.state === 'OPEN') return { action: 'keep', reason: `open ${label}` };
    if (worktree.head !== pr.headRefOid && !worktree.pushed)
      return { action: 'review', reason: `commits not in ${label}` };
    if (idle < options.graceHours * HOUR)
      return { action: 'keep', reason: 'recently active' };
    return {
      action: 'remove',
      reason: `${label} ${pr.state === 'MERGED' ? 'merged' : 'closed'}`,
    };
  }
  if (!worktree.pushed) return { action: 'review', reason: 'unpushed commits' };
  if (idle < options.idleDays * DAY)
    return { action: 'keep', reason: 'active' };
  return { action: 'remove', reason: `idle ${Math.floor(idle / DAY)} days` };
}

/** The newest PR (highest number) whose head is `branch`. */
function newestPr(
  branch: string | undefined,
  prs: readonly SweptPullRequest[],
): SweptPullRequest | undefined {
  let newest: SweptPullRequest | undefined;
  for (const pr of prs) {
    if (branch === undefined || pr.headRefName !== branch) continue;
    if (newest === undefined || pr.number > newest.number) newest = pr;
  }
  return newest;
}

export interface Worktree extends WorktreeEntry {
  readonly dirty: boolean;
  /** HEAD is reachable from a remote-tracking ref. */
  readonly pushed: boolean;
  /** Milliseconds since the epoch. */
  readonly lastActive: number;
  /** Ignored paths a removal would delete beyond build output. */
  readonly ignored: readonly string[];
}

export interface WorktreeEntry {
  readonly path: string;
  readonly head: string;
  /** Undefined on a detached HEAD. */
  readonly branch: string | undefined;
  readonly locked: boolean;
  readonly main: boolean;
}

export type SweptPullRequest = Pick<PullRequest, (typeof SWEPT)[number]>;

export interface Verdict {
  readonly action: 'remove' | 'keep' | 'review';
  readonly reason: string;
}

export interface SweepOptions {
  readonly now: number;
  readonly idleDays: number;
  readonly graceHours: number;
}
