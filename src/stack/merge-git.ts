/**
 * The git steps that `stack restack` and `stack merge` share: finding the
 * worktree a branch is checked out in, and merging in it as the configured
 * agent with a `Co-Authored-By` trailer for the human. Both work only by
 * merge, in the branch's own worktree: never a rebase, a branch switch or a
 * forced push.
 */
import { pinnedBranch } from '../check/branch.ts';
import type { AgentIdentity } from '../harness-config.ts';
import { HostError } from '../host/code-host.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';

/** Every worktree of the repo of `cwd`, by the branch it has checked out. */
export async function listWorktrees(
  cwd: string,
  env: Env,
): Promise<Map<string, string>> {
  const listed = await git(['worktree', 'list', '--porcelain'], cwd, env);
  if (listed.code !== 0)
    throw new StackStop(`git worktree list: ${listed.stderr.trim()}`);
  return parseWorktrees(listed.stdout);
}

/** Branch → worktree path, from `git worktree list --porcelain`. */
export function parseWorktrees(porcelain: string): Map<string, string> {
  const worktrees = new Map<string, string>();
  for (const block of porcelain.split(/\n\s*\n/)) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    if (path !== undefined && branch !== undefined) worktrees.set(branch, path);
  }
  return worktrees;
}

/**
 * The worktree that has `branch` checked out, clean and not pinned to
 * another branch; a stop that says what to do otherwise.
 */
export async function worktreeOf(
  branch: string,
  worktrees: ReadonlyMap<string, string>,
  env: Env,
): Promise<string> {
  const dir = worktrees.get(branch);
  if (dir === undefined)
    throw new StackStop(
      `no worktree has ${branch} checked out; add one with loopfactory worktree add, then run again`,
    );
  const pin = await pinnedBranch(dir, env);
  if (pin !== undefined && pin !== branch)
    throw new StackStop(
      `the worktree ${dir} has ${branch} checked out but is pinned to ${pin}`,
    );
  const dirty = await git(
    ['status', '--porcelain', '--untracked-files=no'],
    dir,
    env,
  );
  if (dirty.stdout.trim() !== '')
    throw new StackStop(
      `the worktree ${dir} (${branch}) has uncommitted changes:\n${dirty.stdout.trimEnd()}`,
    );
  return dir;
}

/**
 * The `-c` options and trailer a merge runs with: the agent's identity from
 * `harness.config.ts`, and the human from git's config as co-author. Without
 * an agent, git's own identity and no trailer.
 */
export async function mergeIdentity(
  agent: AgentIdentity | undefined,
  dir: string,
  env: Env,
): Promise<MergeIdentity> {
  if (agent === undefined) return { options: [], trailer: undefined };
  const name = (await git(['config', 'user.name'], dir, env)).stdout.trim();
  const email = (await git(['config', 'user.email'], dir, env)).stdout.trim();
  return {
    options: [
      '-c',
      `user.name=${agent.name}`,
      '-c',
      `user.email=${agent.email}`,
    ],
    trailer: coAuthor(agent, name, email),
  };
}

/** The human's trailer, or undefined when unset or the agent's own. */
export function coAuthor(
  agent: AgentIdentity,
  name: string,
  email: string,
): string | undefined {
  if (name === '' || email === '') return undefined;
  if (name === agent.name || email === agent.email) return undefined;
  return `Co-Authored-By: ${name} <${email}>`;
}

/**
 * Merges `ref` into the branch checked out in `dir`; true when it changed
 * the branch. A conflict leaves the merge in progress and stops.
 */
export async function mergeInto(request: MergeRequest): Promise<boolean> {
  const { dir, env, ref } = request;
  const ancestor = await git(
    ['merge-base', '--is-ancestor', ref, 'HEAD'],
    dir,
    env,
  );
  if (ancestor.code === 0) return false;
  const merged = await git(
    [
      ...request.identity.options,
      'merge',
      '--no-edit',
      ...(request.strategy ?? []),
      '-m',
      request.message,
      ...(request.identity.trailer === undefined
        ? []
        : ['-m', request.identity.trailer]),
      ref,
    ],
    dir,
    env,
  );
  if (merged.code === 0) return true;
  const inProgress = await git(
    ['rev-parse', '-q', '--verify', 'MERGE_HEAD'],
    dir,
    env,
  );
  if (inProgress.code !== 0)
    throw new StackStop(
      `${request.message} failed in ${dir}:\n${(merged.stderr || merged.stdout).trim()}`,
    );
  const conflicted = await git(
    ['diff', '--name-only', '--diff-filter=U'],
    dir,
    env,
  );
  throw new StackStop(
    [
      `${request.message}: conflicts in ${dir}; the merge is left in progress:`,
      ...conflicted.stdout
        .trim()
        .split('\n')
        .map((file) => `  ${file}`),
      `Resolve and git add them, conclude it with git ${[...request.identity.options, 'commit', '--no-edit', '--cleanup=strip'].join(' ')}, then run again.`,
      'A conflict between parallel tasks means the plan’s files were wrong: correct the plan first (docs/plan/planning.md).',
    ].join('\n'),
  );
}

/** Stops a stack run; the message says why and what to do. */
export class StackStop extends Error {}

/** What `call` answers; a failure of the host stops the run with the words of `say`. */
export async function orStop<T>(
  call: Promise<T>,
  say: (error: HostError) => string,
): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    throw new StackStop(say(error));
  }
}

interface MergeRequest {
  readonly dir: string;
  readonly env: Env;
  readonly ref: string;
  readonly message: string;
  readonly identity: MergeIdentity;
  readonly strategy?: readonly string[];
}

export interface MergeIdentity {
  readonly options: readonly string[];
  readonly trailer: string | undefined;
}
