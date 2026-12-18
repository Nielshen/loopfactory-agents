/**
 * `loopfactory machine --leftovers`: what parallel agents left on the disk,
 * with sizes; `--clean` removes the safe classes only (`./clean.ts`,
 * ADR 0015):
 *
 * - a worktree of this repo whose branch has commits of its own (an entry
 *   `commit…` in the branch's reflog) and whose changes are all in the
 *   default branch (HEAD is reachable from it, or merging HEAD into it
 *   changes nothing: a squash merge), clean, holding no ignored files beyond
 *   build output, not locked, not in use, with no file, index or HEAD
 *   change for `leftoverHours`, no file marked skip-worktree or
 *   assume-unchanged (safe: `git worktree remove` without force; its branch
 *   stays);
 * - a temp dir under one of the harness's own prefixes
 *   (`./temp-prefixes.ts`), holding no git repo (bare ones included) or
 *   worktree, no process working in it, no file in it changed for
 *   `leftoverHours` (safe);
 * - anything else it finds is listed only: a worktree whose branch is gone
 *   on the remote but holds commits not in the default branch, a clean
 *   worktree idle a week, a folder beside the worktrees that is no longer a
 *   worktree, a build folder (`target`, `.turbo`, …) idle `leftoverHours`,
 *   a temp dir of the harness that holds a git repo, a large entry of the
 *   given scratchpad. A name it does not know is left alone.
 */
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import { inspect, processCwds } from '../sweep.ts';
import {
  DISPOSABLE,
  inUseWorktrees,
  parseWorktreeList,
} from '../sweep/judge.ts';
import type { WorktreeEntry } from '../sweep/judge.ts';
import { git, mainCheckout } from '../worktree.ts';
import type { Env } from '../worktree.ts';
import { HARNESS_TEMP_PREFIXES, TRASH_PREFIX } from './temp-prefixes.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTES_PER_HOUR = 60;
/** Nothing modified this recently is removed, whatever `leftoverHours` says. */
const RECENT_MS = HOUR;
const IDLE_DAYS = 7;
/** Build output and caches beyond `DISPOSABLE` that a removal may delete. */
const BUILD_DIRS = [
  'target',
  '.turbo',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.parcel-cache',
];
const SCRATCH_MIN_BYTES = 100e6;
const FIND_TIMEOUT_MS = 120_000;
const BATCH = 4;
/** HEAD reflog entries checked for commits on no ref. */
const MAX_REFLOG = 1000;
/** How many of a walk's recent paths are timed to tell the hour from the window. */
const RECENCY_SAMPLE = 200;
const PROTECTED_BRANCHES = new Set(['main', 'master']);
const UNREADABLE = 'could not read all its files (permission or timeout)';
const HIDDEN =
  'files hidden from git status (skip-worktree or assume-unchanged)';
/** A reflog entry that made a commit on the branch itself. */
const OWN_COMMIT = /^(?:commit|cherry-pick)\b/;

/** Every leftover with its size; worktrees first. */
export async function findLeftovers(
  options: LeftoverOptions,
): Promise<Leftover[]> {
  const repo = await repoContext(options);
  const found: Unsized[] = [];
  if (repo !== undefined) found.push(...(await repoLeftovers(repo, options)));
  found.push(...(await tempLeftovers(repo, options)));
  if (options.scratch !== undefined)
    found.push(...(await scratchLeftovers(options.scratch)));
  return sized(found);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

export async function repoContext(
  options: LeftoverOptions,
): Promise<RepoContext | undefined> {
  const root = await mainCheckout(options.cwd, options.env);
  if (root === undefined) return undefined;
  const listed = await git(
    ['worktree', 'list', '--porcelain'],
    root,
    options.env,
  );
  const entries = parseWorktreeList(listed.stdout);
  const defaultRef = await defaultBranchRef(root, options.env);
  return {
    root,
    entries,
    defaultRef,
    defaultBranch: defaultRef.replace(/^[^/]+\//, ''),
    branches: await branchFacts(root, options.env),
    inUse: inUseWorktrees(
      await processCwds(options.env),
      entries.map((entry) => entry.path),
    ),
    disposable: [...DISPOSABLE, ...BUILD_DIRS, ...options.disposable],
  };
}

async function repoLeftovers(
  repo: RepoContext,
  options: LeftoverOptions,
): Promise<Unsized[]> {
  const found: Unsized[] = [];
  const listedPaths = new Set<string>();
  for (const entry of repo.entries) {
    if (entry.main) continue;
    const verdict = await judgeWorktree(entry, repo, options);
    if (verdict === undefined || !verdict.candidate) continue;
    listedPaths.add(entry.path);
    found.push({
      kind: 'worktree',
      path: entry.path,
      reason: `${entry.branch ?? '(detached)'}: ${verdict.reason}`,
      safe: verdict.safe,
    });
  }
  found.push(
    ...(await orphanWorktreeDirs(
      `${repo.root}.worktrees`,
      new Set(repo.entries.map((entry) => entry.path)),
    )),
  );
  for (const entry of repo.entries)
    if (!listedPaths.has(entry.path))
      found.push(...(await buildDirs(entry.path, options)));
  return found;
}

/**
 * The classification of one worktree from fresh facts; a safe verdict also
 * looks for a file modified within `leftoverHours`. Undefined when git
 * cannot read it.
 */
export async function judgeWorktree(
  entry: WorktreeEntry,
  repo: RepoContext,
  options: LeftoverOptions,
): Promise<Classification | undefined> {
  const facts = await worktreeFacts(entry, repo, options.env).catch(
    () => undefined,
  );
  if (facts === undefined) return undefined;
  const classify = {
    now: options.now,
    leftoverHours: options.leftoverHours,
    defaultRef: repo.defaultRef,
    defaultBranch: repo.defaultBranch,
  };
  const first = classifyWorktree(facts, classify);
  if (!first.safe) return first;
  const walked = await walk(entry.path, windowOf(options));
  return classifyWorktree(
    { ...facts, touched: walked?.touched ?? 'unreadable' },
    classify,
  );
}

/**
 * The verdict for one worktree; first match wins. `candidate` lists it,
 * `safe` lets `--clean` remove it.
 */
export function classifyWorktree(
  facts: WorktreeFacts,
  options: ClassifyOptions,
): Classification {
  const keep = (reason: string): Classification => ({
    candidate: false,
    safe: false,
    reason,
  });
  const review = (reason: string): Classification => ({
    candidate: true,
    safe: false,
    reason,
  });
  if (facts.main) return keep('main checkout');
  if (facts.locked) return keep('locked');
  if (facts.inUse) return keep('in use');
  if (facts.dirty) return keep('uncommitted changes');
  if (facts.hidden) return keep(HIDDEN);
  if (facts.touched === 'unreadable') return keep(UNREADABLE);
  if (facts.stranded)
    return review(
      'holds commits on no branch, tag or remote (a detached HEAD); removing it would lose them',
    );
  const idle = options.now - facts.lastActive;
  if (idle < RECENT_MS || facts.touched === true)
    return keep('modified in the last hour');
  const hours = `idle ${Math.floor(idle / HOUR)} h`;
  const isDefault =
    facts.branch !== undefined &&
    (PROTECTED_BRANCHES.has(facts.branch) ||
      facts.branch === options.defaultBranch);
  if (!isDefault && facts.ownCommits && facts.absorbed) {
    const why = facts.gone
      ? `branch gone on the remote, its changes are in ${options.defaultRef}`
      : `merged into ${options.defaultRef}`;
    if (facts.ignored.length > 0)
      return review(
        `${why}, but holds ignored files: ${facts.ignored.slice(0, 3).join(', ')}`,
      );
    if (idle < options.leftoverHours * HOUR)
      return review(`${why}, ${hours} (safe after ${options.leftoverHours} h)`);
    if (facts.touched === 'window')
      return review(
        `${why}, but a file changed in the last ${options.leftoverHours} h`,
      );
    if (facts.submodules)
      return review(
        `${why}, but holds submodules, which git worktree remove refuses`,
      );
    return { candidate: true, safe: true, reason: `${why}, ${hours}` };
  }
  if (!isDefault && facts.ownCommits && facts.gone)
    return review(
      `branch gone on the remote, but holds commits not in ${options.defaultRef}`,
    );
  if (idle >= IDLE_DAYS * DAY)
    return review(`clean, idle ${Math.floor(idle / DAY)} days`);
  return keep(facts.ownCommits ? 'active' : 'no commits of its own');
}

async function worktreeFacts(
  entry: WorktreeEntry,
  repo: RepoContext,
  env: Env,
): Promise<WorktreeFacts> {
  const worktree = await inspect(entry, repo.disposable, env);
  const branch =
    entry.branch === undefined ? undefined : repo.branches.get(entry.branch);
  return {
    main: entry.main,
    locked: entry.locked,
    inUse: repo.inUse.has(entry.path),
    dirty: worktree.dirty,
    ...(await indexFlags(entry.path, env)),
    lastActive: worktree.lastActive,
    branch: entry.branch,
    ownCommits:
      entry.branch !== undefined &&
      (await hasOwnCommits(entry.branch, repo.root, env)),
    absorbed: await absorbed(entry.head, repo.defaultRef, repo.root, env),
    stranded: await hasStrandedCommits(entry.path, entry.head, env),
    gone: branch?.gone ?? false,
    ignored: worktree.ignored,
    touched: undefined,
  };
}

/**
 * From one `git ls-files -v -s`: `hidden`, tracked files git status does
 * not show, tagged `S` (skip-worktree, every file outside a sparse
 * checkout's cone too) or in lower case (assume-unchanged), whose local
 * edits `git worktree remove` would not see; `submodules`, gitlink entries
 * (mode 160000), which `git worktree remove` refuses.
 */
async function indexFlags(
  path: string,
  env: Env,
): Promise<{ hidden: boolean; submodules: boolean }> {
  const listed = await git(['ls-files', '-v', '-s'], path, env);
  if (listed.code !== 0) return { hidden: true, submodules: true };
  const lines = listed.stdout.split('\n');
  return {
    hidden: lines.some((line) => line.startsWith('S ') || /^[a-z] /.test(line)),
    submodules: lines.some((line) => /^\S+ 160000 /.test(line)),
  };
}

/** The branch's reflog holds a commit made on it, beyond its creation. */
async function hasOwnCommits(
  branch: string,
  root: string,
  env: Env,
): Promise<boolean> {
  const log = await git(
    ['reflog', 'show', '--format=%gs', `refs/heads/${branch}`, '--'],
    root,
    env,
  );
  if (log.code !== 0) return false;
  return log.stdout.split('\n').some((line) => OWN_COMMIT.test(line));
}

/**
 * The worktree's HEAD, or a commit in its own HEAD reflog (a detached HEAD
 * left behind), is on no branch, tag or remote: `git worktree remove`
 * deletes that reflog, so those commits would be lost. True when git
 * cannot tell.
 */
async function hasStrandedCommits(
  path: string,
  head: string,
  env: Env,
): Promise<boolean> {
  const log = await git(['log', '-g', '--format=%H', 'HEAD', '--'], path, env);
  const commits = [
    ...new Set([head, ...log.stdout.split('\n').filter((line) => line !== '')]),
  ].slice(0, MAX_REFLOG);
  const left = await git(
    [
      'rev-list',
      '-n',
      '1',
      ...commits,
      '--not',
      '--branches',
      '--tags',
      '--remotes',
    ],
    path,
    env,
  );
  return left.code !== 0 || left.stdout.trim() !== '';
}

/**
 * Every change of `head` is in `defaultRef`: `head` is reachable from it, or
 * merging `head` into it gives its own tree (a squash merge took it in).
 */
async function absorbed(
  head: string,
  defaultRef: string,
  root: string,
  env: Env,
): Promise<boolean> {
  const ancestor = await git(
    ['merge-base', '--is-ancestor', head, defaultRef],
    root,
    env,
  );
  if (ancestor.code === 0) return true;
  const [merged, tree] = await Promise.all([
    git(['merge-tree', '--write-tree', defaultRef, head], root, env),
    git(['rev-parse', `${defaultRef}^{tree}`], root, env),
  ]);
  if (merged.code !== 0 || tree.code !== 0) return false;
  return merged.stdout.split('\n')[0]?.trim() === tree.stdout.trim();
}

/** `origin/HEAD`'s target (`origin/main`), else `origin/main`, else `main`. */
async function defaultBranchRef(root: string, env: Env): Promise<string> {
  const head = await git(
    ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'],
    root,
    env,
  );
  if (head.code === 0 && head.stdout.trim() !== '') return head.stdout.trim();
  const origin = await git(
    ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'],
    root,
    env,
  );
  return origin.code === 0 ? 'origin/main' : 'main';
}

/** Whether each local branch's upstream is gone. */
async function branchFacts(
  root: string,
  env: Env,
): Promise<Map<string, BranchFacts>> {
  const listed = await git(
    [
      'for-each-ref',
      'refs/heads',
      '--format=%(refname:short)%00%(upstream:track)',
    ],
    root,
    env,
  );
  const facts = new Map<string, BranchFacts>();
  for (const line of listed.stdout.split('\n')) {
    const [name, track = ''] = line.split('\0');
    if (name === undefined || name === '') continue;
    facts.set(name, { gone: track.includes('gone') });
  }
  return facts;
}

/** Folders beside the worktrees that git no longer knows as worktrees. */
async function orphanWorktreeDirs(
  base: string,
  registered: ReadonlySet<string>,
): Promise<Unsized[]> {
  const names = await readdir(base).catch(() => []);
  const found: Unsized[] = [];
  for (const name of names) {
    const path = join(base, name);
    if (registered.has(path) || !(await isDir(path))) continue;
    found.push({
      kind: 'removed-worktree',
      path,
      reason: 'beside the worktrees, but no longer a git worktree',
      safe: false,
    });
  }
  return found;
}

async function buildDirs(
  worktree: string,
  options: LeftoverOptions,
): Promise<Unsized[]> {
  const found: Unsized[] = [];
  for (const name of BUILD_DIRS) {
    const path = join(worktree, name);
    const info = await lstat(path).catch(() => undefined);
    if (info === undefined || !info.isDirectory()) continue;
    const idle = options.now - info.mtimeMs;
    if (idle < options.leftoverHours * HOUR) continue;
    found.push({
      kind: 'build-dir',
      path,
      reason: `build output, idle ${Math.floor(idle / HOUR)} h`,
      safe: false,
    });
  }
  return found;
}

/** The OS temp dir's folders under the harness's own prefixes; nothing else. */
async function tempLeftovers(
  repo: RepoContext | undefined,
  options: LeftoverOptions,
): Promise<Unsized[]> {
  const tmpDir = await realpath(options.tmpDir).catch(() => options.tmpDir);
  const names = await readdir(tmpDir).catch(() => []);
  const candidates: { path: string; idle: number }[] = [];
  const found: Unsized[] = [];
  for (const name of names) {
    if (name.startsWith(TRASH_PREFIX)) {
      found.push({
        kind: 'temp-dir',
        path: join(tmpDir, name),
        reason: 'left by a removal that stopped halfway; remove it by hand',
        safe: false,
      });
      continue;
    }
    if (!HARNESS_TEMP_PREFIXES.some((prefix) => name.startsWith(prefix)))
      continue;
    const path = join(tmpDir, name);
    const info = await lstat(path).catch(() => undefined);
    if (info === undefined || !info.isDirectory()) continue;
    if (process.getuid !== undefined && info.uid !== process.getuid()) continue;
    const idle = options.now - info.mtimeMs;
    if (idle >= RECENT_MS) candidates.push({ path, idle });
  }
  const context = {
    repo,
    cwds: candidates.length === 0 ? [] : await processCwds(options.env),
    windowMs: windowOf(options),
  };
  for (let index = 0; index < candidates.length; index += BATCH) {
    const batch = candidates.slice(index, index + BATCH);
    const blockers = await Promise.all(
      batch.map(({ path }) => tempBlocker(path, context)),
    );
    batch.forEach(({ path, idle }, at) => {
      const blocker = blockers[at];
      found.push({
        kind: 'temp-dir',
        path,
        reason: `harness temp dir, folder idle ${Math.floor(idle / HOUR)} h${blocker === undefined ? '' : `, but ${blocker}`}`,
        safe: blocker === undefined,
      });
    });
  }
  return found;
}

/**
 * Why a harness temp dir must stay: it is or holds a worktree of the repo,
 * a process works in it, it holds a git repo (`.git`, or a bare repo's
 * `HEAD` beside `objects/` and `refs/`) at any depth, a file in it changed
 * within `windowMs`, or it cannot be read. Paths are compared as real
 * paths: `lsof` reports `/private/var/…` where the temp dir says `/var/…`.
 */
export async function tempBlocker(
  path: string,
  context: TempContext,
): Promise<string | undefined> {
  const real = await realpath(path).catch(() => path);
  const within = (other: string): boolean =>
    other === real || other.startsWith(`${real}/`);
  const registered = context.repo?.entries.find((entry) => within(entry.path));
  if (registered !== undefined) return `holds the worktree ${registered.path}`;
  if (context.cwds.some(within)) return 'in use';
  const walked = await walk(real, context.windowMs);
  if (walked === undefined || walked.touched === 'unreadable')
    return UNREADABLE;
  if (walked.repo) return 'holds a git repo or worktree';
  if (walked.touched === true) return 'modified in the last hour';
  if (walked.touched === 'window')
    return `a file changed in the last ${Math.round(context.windowMs / HOUR)} h`;
  return undefined;
}

/** The scratchpad's entries of 100 MB or more; listed, never removed. */
async function scratchLeftovers(scratch: string): Promise<Unsized[]> {
  const names = await readdir(scratch).catch(() => []);
  const found: Unsized[] = names.map((name) => ({
    kind: 'scratch',
    path: join(scratch, name),
    reason: 'in the scratchpad',
    safe: false,
  }));
  const withSize = await sized(found);
  return withSize.filter((entry) => entry.bytes >= SCRATCH_MIN_BYTES);
}

async function sized(found: readonly Unsized[]): Promise<Leftover[]> {
  const result: Leftover[] = [];
  for (let index = 0; index < found.length; index += BATCH) {
    const batch = found.slice(index, index + BATCH);
    const sizes = await Promise.all(batch.map((entry) => diskUsage(entry)));
    batch.forEach((entry, at) => {
      result.push({ ...entry, bytes: sizes[at] ?? 0 });
    });
  }
  return result;
}

async function diskUsage(entry: Unsized | Leftover): Promise<number> {
  if ('bytes' in entry) return entry.bytes;
  const result = await exec(['du', '-sk', entry.path], {
    cwd: '/',
    timeoutMs: FIND_TIMEOUT_MS,
  });
  const kib = Number(result.stdout.trim().split(/\s/)[0]);
  return Number.isFinite(kib) ? kib * 1024 : 0;
}

/**
 * One walk of the tree below `path`, symlinks not followed: whether it holds
 * a git repo (a `.git` entry, or a `HEAD` file beside `objects/` and
 * `refs/`, a bare repo), and how recently a file outside `.git` changed.
 * Undefined when `find` fails or times out.
 */
async function walk(path: string, windowMs: number): Promise<Walk | undefined> {
  const minutes = String(Math.ceil(windowMs / (HOUR / MINUTES_PER_HOUR)));
  const found = await exec(
    [
      'find',
      path,
      '-name',
      '.git',
      '-print',
      '-prune',
      '-o',
      '-mmin',
      `-${minutes}`,
      '-print',
      '-o',
      '-type',
      'f',
      '-name',
      'HEAD',
      '-print',
    ],
    { cwd: '/', timeoutMs: FIND_TIMEOUT_MS },
  );
  if (found.code !== 0) return undefined;
  let repo = false;
  const recent: string[] = [];
  for (const line of found.stdout.split('\n')) {
    if (line === '') continue;
    if (basename(line) === '.git') {
      repo = true;
      continue;
    }
    const dir = dirname(line);
    if (
      basename(line) === 'HEAD' &&
      (await isDir(join(dir, 'objects'))) &&
      (await isDir(join(dir, 'refs')))
    )
      repo = true;
    recent.push(line);
  }
  return { repo, touched: await recency(recent, windowMs) };
}

/** Of the paths `find` printed as changed within the window, whether one changed in the last hour. */
async function recency(
  paths: readonly string[],
  windowMs: number,
): Promise<Touched> {
  const hour = Date.now() - RECENT_MS;
  const window = Date.now() - windowMs;
  const times = await Promise.all(
    paths.slice(0, RECENCY_SAMPLE).map((each) =>
      lstat(each).then(
        (info) => info.mtimeMs,
        () => 0,
      ),
    ),
  );
  if (times.some((time) => time >= hour)) return true;
  if (paths.length > RECENCY_SAMPLE || times.some((time) => time >= window))
    return 'window';
  return false;
}

/** The idle window: `leftoverHours`, never less than an hour. */
export function windowOf(options: LeftoverOptions): number {
  return Math.max(RECENT_MS, options.leftoverHours * HOUR);
}

async function isDir(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  );
}

export interface LeftoverOptions {
  readonly cwd: string;
  readonly env: Env;
  readonly now: number;
  readonly leftoverHours: number;
  /** The OS temp dir, where the harness's temp dirs lie. */
  readonly tmpDir: string;
  /** A session scratchpad whose large entries are listed. */
  readonly scratch: string | undefined;
  /** `sweep.disposable` of `harness.config.ts`. */
  readonly disposable: readonly string[];
}

export interface Leftover extends Unsized {
  readonly bytes: number;
}

interface Unsized {
  readonly kind:
    | 'worktree'
    | 'removed-worktree'
    | 'build-dir'
    | 'temp-dir'
    | 'scratch';
  readonly path: string;
  readonly reason: string;
  /** `--clean` removes it. */
  readonly safe: boolean;
}

export interface WorktreeFacts {
  readonly main: boolean;
  readonly locked: boolean;
  readonly inUse: boolean;
  readonly dirty: boolean;
  /** Tracked files marked skip-worktree or assume-unchanged. */
  readonly hidden: boolean;
  /** Gitlink entries: submodules, which `git worktree remove` refuses. */
  readonly submodules: boolean;
  /** Milliseconds since the epoch: the last commit, index or HEAD change. */
  readonly lastActive: number;
  readonly branch: string | undefined;
  /** The branch's reflog holds a commit made on it. */
  readonly ownCommits: boolean;
  /** Every change of HEAD is in the default branch. */
  readonly absorbed: boolean;
  /** HEAD or a commit in the worktree's HEAD reflog is on no branch, tag or remote. */
  readonly stranded: boolean;
  /** The branch's upstream is gone on the remote. */
  readonly gone: boolean;
  /** Ignored paths a removal would delete beyond build output. */
  readonly ignored: readonly string[];
  /** The newest file: undefined when not looked at yet. */
  readonly touched: Touched | undefined;
}

export interface ClassifyOptions {
  readonly now: number;
  readonly leftoverHours: number;
  /** `origin/main` or `main`. */
  readonly defaultRef: string;
  readonly defaultBranch: string;
}

export interface Classification {
  readonly candidate: boolean;
  readonly safe: boolean;
  readonly reason: string;
}

interface TempContext {
  readonly repo: RepoContext | undefined;
  /** Working directories of running processes. */
  readonly cwds: readonly string[];
  readonly windowMs: number;
}

interface Walk {
  readonly repo: boolean;
  readonly touched: Touched;
}

/**
 * `true` a file changed in the last hour, `'window'` within `leftoverHours`,
 * `'unreadable'` the walk failed (a permission error or the timeout).
 */
type Touched = boolean | 'window' | 'unreadable';

export interface RepoContext {
  readonly root: string;
  readonly entries: readonly WorktreeEntry[];
  readonly defaultRef: string;
  readonly defaultBranch: string;
  readonly branches: ReadonlyMap<string, BranchFacts>;
  readonly inUse: ReadonlySet<string>;
  readonly disposable: readonly string[];
}

interface BranchFacts {
  readonly gone: boolean;
}
