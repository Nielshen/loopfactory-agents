/**
 * `loopfactory machine --leftovers`: what parallel agents left on the disk,
 * with sizes, and with `--clean` the removal of the safe classes only
 * (ADR 0015):
 *
 * - a worktree of this repo whose branch is merged into the default branch
 *   or gone on the remote, clean, holding no ignored files beyond build
 *   output, not locked, not in use, idle `leftoverHours` (safe: removed by
 *   `git worktree remove` without force; its branch stays);
 * - a temp dir of the harness itself (`lf-`, `loopfactory-` in the OS temp
 *   dir) idle `leftoverHours` (safe);
 * - a clean worktree idle a week, a folder beside the worktrees that is no
 *   longer a worktree, a build folder (`target`, `.turbo`, …) idle
 *   `leftoverHours`, a large entry of the given scratchpad (listed only).
 *
 * Nothing modified in the last hour is removed, whatever the settings:
 * `--clean` looks again right before each removal (git status, and `find
 * -mmin -60` over the whole folder).
 */
import { lstat, readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Io } from '../check.ts';
import { exec } from '../check/shared.ts';
import { inspect, processCwds } from '../sweep.ts';
import {
  DISPOSABLE,
  inUseWorktrees,
  parseWorktreeList,
} from '../sweep/judge.ts';
import type { Worktree } from '../sweep/judge.ts';
import { git, mainCheckout } from '../worktree.ts';
import type { Env } from '../worktree.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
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
const HARNESS_TEMP = /^(?:lf|loopfactory)-/;
const SCRATCH_MIN_BYTES = 100e6;
const DU_TIMEOUT_MS = 120_000;
const DU_BATCH = 4;
const PROTECTED_BRANCHES = new Set(['main', 'master']);

/** Every leftover with its size; worktrees first. */
export async function findLeftovers(
  options: LeftoverOptions,
): Promise<Leftover[]> {
  const root = await mainCheckout(options.cwd, options.env);
  const found: Unsized[] = [];
  if (root !== undefined) found.push(...(await repoLeftovers(root, options)));
  found.push(...(await tempLeftovers(options)));
  if (options.scratch !== undefined)
    found.push(...(await scratchLeftovers(options.scratch)));
  return sized(found);
}

/**
 * Removes the safe leftovers, each after a fresh look; prints each removal
 * and the space freed. A leftover that changed since is skipped and named.
 */
export async function cleanLeftovers(
  leftovers: readonly Leftover[],
  options: LeftoverOptions,
  io: Io,
): Promise<CleanResult> {
  let freed = 0;
  let failed = false;
  for (const leftover of leftovers) {
    if (!leftover.safe) continue;
    const blocker = await stillSafe(leftover, options);
    if (blocker !== undefined) {
      io.log(`Kept ${leftover.path}: ${blocker}`);
      continue;
    }
    const removed = await removeLeftover(leftover, options);
    if (removed !== undefined) {
      io.error(`machine: could not remove ${leftover.path}: ${removed}`);
      failed = true;
      continue;
    }
    freed += leftover.bytes;
    io.log(`Removed ${leftover.path} (${formatBytes(leftover.bytes)})`);
  }
  io.log(`machine: freed ${formatBytes(freed)}`);
  return { freedBytes: freed, failed };
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  return `${Math.round(bytes / 1e6)} MB`;
}

async function repoLeftovers(
  root: string,
  options: LeftoverOptions,
): Promise<Unsized[]> {
  const listed = await git(
    ['worktree', 'list', '--porcelain'],
    root,
    options.env,
  );
  const entries = parseWorktreeList(listed.stdout);
  const defaultRef = await defaultBranchRef(root, options.env);
  const branches = await branchFacts(root, options.env);
  const inUse = inUseWorktrees(
    await processCwds(options.env),
    entries.map((entry) => entry.path),
  );
  const disposable = [...DISPOSABLE, ...BUILD_DIRS, ...options.disposable];
  const found: Unsized[] = [];
  const listedPaths = new Set<string>();
  for (const entry of entries) {
    if (entry.main) continue;
    const worktree = await inspect(entry, disposable, options.env).catch(
      () => undefined,
    );
    if (worktree === undefined) continue;
    const verdict = classifyWorktree(
      await worktreeFacts(worktree, {
        inUse: inUse.has(entry.path),
        defaultRef,
        branches,
        env: options.env,
      }),
      {
        now: options.now,
        leftoverHours: options.leftoverHours,
        defaultRef,
        defaultBranch: defaultRef.replace(/^[^/]+\//, ''),
      },
    );
    if (!verdict.candidate) continue;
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
      `${root}.worktrees`,
      new Set(entries.map((entry) => entry.path)),
    )),
  );
  for (const entry of entries)
    if (!listedPaths.has(entry.path))
      found.push(...(await buildDirs(entry.path, options)));
  return found;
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
  if (facts.main) return keep('main checkout');
  if (facts.locked) return keep('locked');
  if (facts.inUse) return keep('in use');
  if (facts.dirty) return keep('uncommitted changes');
  const idle = options.now - facts.lastActive;
  if (idle < RECENT_MS) return keep('modified in the last hour');
  const hours = `idle ${Math.floor(idle / HOUR)} h`;
  const isDefault =
    facts.branch !== undefined &&
    (PROTECTED_BRANCHES.has(facts.branch) ||
      facts.branch === options.defaultBranch);
  const merged = !isDefault && (facts.gone || (facts.ancestor && facts.pushed));
  if (merged) {
    const why = facts.gone
      ? 'branch gone on the remote'
      : `merged into ${options.defaultRef}`;
    if (facts.ignored.length > 0)
      return {
        candidate: true,
        safe: false,
        reason: `${why}, but holds ignored files: ${facts.ignored.slice(0, 3).join(', ')}`,
      };
    if (idle >= options.leftoverHours * HOUR)
      return { candidate: true, safe: true, reason: `${why}, ${hours}` };
    return {
      candidate: true,
      safe: false,
      reason: `${why}, ${hours} (safe after ${options.leftoverHours} h)`,
    };
  }
  if (idle >= IDLE_DAYS * DAY)
    return {
      candidate: true,
      safe: false,
      reason: `clean, idle ${Math.floor(idle / DAY)} days`,
    };
  return keep('active');
}

async function worktreeFacts(
  worktree: Worktree,
  context: FactsContext,
): Promise<WorktreeFacts> {
  const branch =
    worktree.branch === undefined
      ? undefined
      : context.branches.get(worktree.branch);
  const ancestor = await git(
    ['merge-base', '--is-ancestor', worktree.head, context.defaultRef],
    worktree.path,
    context.env,
  );
  return {
    main: worktree.main,
    locked: worktree.locked,
    inUse: context.inUse,
    dirty: worktree.dirty,
    lastActive: worktree.lastActive,
    branch: worktree.branch,
    ancestor: ancestor.code === 0,
    pushed:
      branch !== undefined &&
      branch.upstream !== '' &&
      branch.upstream !== context.defaultRef,
    gone: branch?.gone ?? false,
    ignored: worktree.ignored,
  };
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

/** Each local branch's upstream and whether that upstream is gone. */
async function branchFacts(
  root: string,
  env: Env,
): Promise<Map<string, BranchFacts>> {
  const listed = await git(
    [
      'for-each-ref',
      'refs/heads',
      '--format=%(refname:short)%00%(upstream:short)%00%(upstream:track)',
    ],
    root,
    env,
  );
  const facts = new Map<string, BranchFacts>();
  for (const line of listed.stdout.split('\n')) {
    const [name, upstream = '', track = ''] = line.split('\0');
    if (name === undefined || name === '') continue;
    facts.set(name, { upstream, gone: track.includes('gone') });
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

async function tempLeftovers(options: LeftoverOptions): Promise<Unsized[]> {
  const names = await readdir(options.tmpDir).catch(() => []);
  const found: Unsized[] = [];
  for (const name of names) {
    if (!HARNESS_TEMP.test(name)) continue;
    const path = join(options.tmpDir, name);
    const info = await lstat(path).catch(() => undefined);
    if (info === undefined || !info.isDirectory()) continue;
    if (process.getuid !== undefined && info.uid !== process.getuid()) continue;
    const idle = options.now - info.mtimeMs;
    if (idle < RECENT_MS) continue;
    const safe = idle >= options.leftoverHours * HOUR;
    found.push({
      kind: 'temp-dir',
      path,
      reason: `harness temp dir, idle ${Math.floor(idle / HOUR)} h${safe ? '' : ` (safe after ${options.leftoverHours} h)`}`,
      safe,
    });
  }
  return found;
}

/** The scratchpad's entries of 100 MB or more; listed, never removed. */
async function scratchLeftovers(scratch: string): Promise<Unsized[]> {
  const names = await readdir(scratch).catch(() => []);
  const found: Unsized[] = [];
  for (const name of names)
    found.push({
      kind: 'scratch',
      path: join(scratch, name),
      reason: 'in the scratchpad',
      safe: false,
    });
  const withSize = await sized(found);
  return withSize.filter((entry) => entry.bytes >= SCRATCH_MIN_BYTES);
}

async function sized(found: readonly Unsized[]): Promise<Leftover[]> {
  const result: Leftover[] = [];
  for (let index = 0; index < found.length; index += DU_BATCH) {
    const batch = found.slice(index, index + DU_BATCH);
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
    timeoutMs: DU_TIMEOUT_MS,
  });
  const kib = Number(result.stdout.trim().split(/\s/)[0]);
  return Number.isFinite(kib) ? kib * 1024 : 0;
}

/** Why a safe leftover must stay after all, undefined when it may go. */
async function stillSafe(
  leftover: Leftover,
  options: LeftoverOptions,
): Promise<string | undefined> {
  const recent = await exec(
    ['find', leftover.path, '-mmin', '-60', '-print', '-quit'],
    { cwd: '/', timeoutMs: DU_TIMEOUT_MS },
  );
  if (recent.code !== 0) return 'could not look for recent changes';
  if (recent.stdout.trim() !== '')
    return `modified in the last hour (${basename(recent.stdout.trim())})`;
  if (leftover.kind !== 'worktree') return undefined;
  const status = await git(
    ['--no-optional-locks', 'status', '--porcelain'],
    leftover.path,
    options.env,
  );
  if (status.code !== 0) return 'git status failed';
  if (status.stdout.trim() !== '') return 'uncommitted changes';
  return undefined;
}

/** Undefined when removed, else why not. */
async function removeLeftover(
  leftover: Leftover,
  options: LeftoverOptions,
): Promise<string | undefined> {
  if (leftover.kind === 'worktree') {
    const root = await mainCheckout(options.cwd, options.env);
    if (root === undefined) return 'not in a git repo';
    const removed = await git(
      ['worktree', 'remove', leftover.path],
      root,
      options.env,
    );
    return removed.code === 0 ? undefined : removed.stderr.trim();
  }
  if (leftover.kind !== 'temp-dir') return 'not a safe class';
  try {
    await rm(leftover.path, { recursive: true });
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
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
  /** The OS temp dir, where leaked test dirs of the harness lie. */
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
  /** Milliseconds since the epoch. */
  readonly lastActive: number;
  readonly branch: string | undefined;
  /** HEAD is reachable from the default branch. */
  readonly ancestor: boolean;
  /** The branch has an upstream of its own (not the default branch). */
  readonly pushed: boolean;
  /** The branch's upstream is gone on the remote. */
  readonly gone: boolean;
  /** Ignored paths a removal would delete beyond build output. */
  readonly ignored: readonly string[];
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

interface CleanResult {
  readonly freedBytes: number;
  readonly failed: boolean;
}

interface FactsContext {
  readonly inUse: boolean;
  readonly defaultRef: string;
  readonly branches: ReadonlyMap<string, BranchFacts>;
  readonly env: Env;
}

interface BranchFacts {
  readonly upstream: string;
  readonly gone: boolean;
}
