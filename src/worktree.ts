/**
 * `loopfactory worktree` (docs/plan/planning.md, section 8): one worktree per
 * task, beside the repo and pinned to its branch.
 *
 *   loopfactory worktree add <name> [--branch <branch>] [--from <ref>]
 *   loopfactory worktree pin-check
 *
 * `add` puts the worktree at `<repo>.worktrees/<name>`, a sibling of the main
 * checkout, so a worktree is never nested in another one. The branch
 * (default `feat/<name>`) is created from `--from` (default `origin/main`,
 * else `main`), or checked out when it exists. The worktree is pinned: its
 * branch is written to `loopfactory-pin` in the worktree's own git folder.
 * `pin-check`, and the `branch` rule of `check`, fail when the worktree is
 * on another branch than its pin, so parallel workers that share a machine
 * do not commit on each other's branches; a worktree without a pin passes.
 *
 * Exit codes: 0 done; 1 git refused or the pin does not match; 2 usage error.
 */
import { writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Io } from './check.ts';
import { pinFile, pinnedBranch } from './check/branch.ts';
import { exec } from './check/shared.ts';

const USAGE =
  'usage: loopfactory worktree <add <name> [--branch <branch>] [--from <ref>] | pin-check>';
const NAME = /^[a-z0-9][a-z0-9._-]*$/;
const DEFAULT_BASE = 'main';

export async function worktree(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const [sub, ...rest] = args;
  if (sub === 'pin-check' && rest.length === 0) return pinCheck(io, cwd, env);
  const options = sub === 'add' ? parseAddArgs(rest) : undefined;
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const start = options.from ?? (await defaultStart(cwd, env));
  const result = await addWorktree({ ...options, start, cwd, env });
  if (typeof result === 'string') {
    io.error(`worktree add: ${result}`);
    return 1;
  }
  io.log(`worktree add: ${result.path} on ${options.branch} (pinned)`);
  return 0;
}

/**
 * Adds the pinned worktree `<main checkout>.worktrees/<name>` on `branch`;
 * the reason as a string when git refuses.
 */
export async function addWorktree(
  request: AddRequest,
): Promise<{ path: string } | string> {
  if (!NAME.test(request.name))
    return `"${request.name}" is not a worktree name (lowercase, no slash)`;
  const root = await mainCheckout(request.cwd, request.env);
  if (root === undefined) return `${request.cwd} is not in a git repo`;
  const valid = await git(
    ['check-ref-format', '--branch', request.branch],
    root,
    request.env,
  );
  if (valid.code !== 0) return `"${request.branch}" is not a branch name`;
  const path = worktreePath(root, request.name);
  const exists = await git(
    ['rev-parse', '--verify', '--quiet', `refs/heads/${request.branch}`],
    root,
    request.env,
  );
  if (exists.code !== 0) {
    const start = await git(
      [
        'rev-parse',
        '--verify',
        '--quiet',
        '--end-of-options',
        `${request.start}^{commit}`,
      ],
      root,
      request.env,
    );
    if (start.code !== 0) return `"${request.start}" is not a commit`;
  }
  const add =
    exists.code === 0
      ? ['worktree', 'add', path, request.branch]
      : ['worktree', 'add', '-b', request.branch, path, request.start];
  const added = await git(add, root, request.env);
  if (added.code !== 0) return lastLine(added.stderr);
  const pinned = await writePin(path, request.branch, request.env);
  return pinned ?? { path };
}

/** `<main checkout>.worktrees/<name>`: beside the repo, never inside it. */
export function worktreePath(mainRoot: string, name: string): string {
  return join(dirname(mainRoot), `${basename(mainRoot)}.worktrees`, name);
}

/** The main checkout of the repo `cwd` is in, also from inside a worktree. */
export async function mainCheckout(
  cwd: string,
  env: Env,
): Promise<string | undefined> {
  const common = await git(
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    cwd,
    env,
  );
  if (common.code !== 0) return undefined;
  return dirname(common.stdout.trim());
}

/** `origin/<base>` when the remote branch is known, else `<base>`. */
export async function startOf(
  base: string,
  cwd: string,
  env: Env,
): Promise<string> {
  if (base === DEFAULT_BASE) return defaultStart(cwd, env);
  const remote = await git(
    ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}`],
    cwd,
    env,
  );
  return remote.code === 0 ? `origin/${base}` : base;
}

/** `origin/main` when the remote branch is known, else `main`. */
export async function defaultStart(cwd: string, env: Env): Promise<string> {
  const remote = `origin/${DEFAULT_BASE}`;
  const known = await git(
    ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}`],
    cwd,
    env,
  );
  return known.code === 0 ? remote : DEFAULT_BASE;
}

async function pinCheck(io: Io, cwd: string, env: Env): Promise<number> {
  const pin = await pinnedBranch(cwd, env);
  if (pin === undefined) {
    io.log('worktree pin-check: no pin, nothing to check');
    return 0;
  }
  const current = await git(['branch', '--show-current'], cwd, env);
  const branch = current.stdout.trim();
  if (branch === pin) {
    io.log(`worktree pin-check: on ${pin}`);
    return 0;
  }
  io.error(
    `worktree pin-check: this worktree is pinned to ${pin} but is on ${branch === '' ? 'a detached HEAD' : branch}`,
  );
  return 1;
}

function parseAddArgs(args: readonly string[]): AddOptions | undefined {
  let name: string | undefined;
  let branch: string | undefined;
  let from: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = args[index + 1];
    if (arg === '--branch' && isValue(value)) {
      branch = value;
      index += 1;
    } else if (arg === '--from' && isValue(value)) {
      from = value;
      index += 1;
    } else if (arg !== undefined && !arg.startsWith('-') && name === undefined)
      name = arg;
    else return undefined;
  }
  if (name === undefined) return undefined;
  return { name, branch: branch ?? `feat/${name}`, from };
}

async function writePin(
  path: string,
  branch: string,
  env: Env,
): Promise<string | undefined> {
  const file = await pinFile(path, env);
  if (file === undefined) return `no git folder for ${path}`;
  await writeFile(file, `${branch}\n`);
  return undefined;
}

/** Runs git without the user's hooks prompting; stdout, stderr and code. */
export function git(
  args: readonly string[],
  cwd: string,
  env: Env,
): ReturnType<typeof exec> {
  return exec(['git', ...args], {
    cwd,
    env: { ...env, GIT_TERMINAL_PROMPT: '0' },
  });
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1) ?? 'git failed';
}

export interface AddRequest {
  readonly name: string;
  readonly branch: string;
  readonly start: string;
  readonly cwd: string;
  readonly env: Env;
}

export type Env = Record<string, string | undefined>;

interface AddOptions {
  readonly name: string;
  readonly branch: string;
  readonly from: string | undefined;
}

/** A flag value, never another flag: git and gh would read `-x` as an option. */
function isValue(value: string | undefined): value is string {
  return value !== undefined && value !== '' && !value.startsWith('-');
}
