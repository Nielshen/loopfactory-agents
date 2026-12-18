/**
 * `loopfactory stack delete-branch`: deletes a branch on GitHub only when no
 * open pull request is stacked on it.
 *
 *   loopfactory stack delete-branch <branch> [--repo <owner/name>]
 *
 * GitHub closes every open PR whose base branch is deleted, and a closed PR
 * cannot be reopened onto a branch that is gone
 * (docs/lessons/2026-12-18-deleted-base-closes-stack.md). So the PRs stacked
 * on `<branch>` must be retargeted first; until then this refuses and names
 * them with the `gh pr edit` that retargets each. `main`, `master` and the
 * repo's default branch are never deleted, and a name git would refuse as a
 * branch (`..`, a leading dot, `.lock`, all digits) is a usage error, so the
 * API path holds one branch ref and nothing else. The local branch is left
 * alone. The PR list and the delete are two calls: a PR opened onto the
 * branch between them is still closed.
 *
 * Exit codes: 0 deleted; 1 refused or `gh` failed; 2 usage error.
 */
import type { Io } from '../check.ts';
import { isRecord } from '../check/shared.ts';
import { deleteBranchUnlessStacked, run } from '../handoff/gh.ts';
import type { Gh } from '../handoff/gh.ts';
import { BodyError } from '../handoff/sections.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';

const USAGE =
  'usage: loopfactory stack delete-branch <branch> [--repo <owner/name>]';
const PROTECTED = new Set(['main', 'master', 'HEAD']);
/** Word characters, dots, slashes and dashes, starting with a word character, not all digits. */
const BRANCH = /^(?!\d+$)\w[\w./-]*$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

export async function deleteBranch(
  args: readonly string[],
  io: Io,
  cwd: string,
  env: Env,
): Promise<number> {
  const options = parseDeleteArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const { branch } = options;
  const format = await git(['check-ref-format', '--branch', branch], cwd, env);
  if (format.code !== 0 || format.stdout.trim() !== branch) {
    io.error(`stack delete-branch: ${branch} is not a valid branch name`);
    return 2;
  }
  const gh = {
    cwd,
    env: options.repo === undefined ? env : { ...env, GH_REPO: options.repo },
  };
  try {
    if (PROTECTED.has(branch) || branch === (await defaultBranch(gh))) {
      io.error(`stack delete-branch: ${branch} is never deleted`);
      return 1;
    }
    const stacked = await deleteBranchUnlessStacked(branch, gh);
    if (stacked.length === 0) {
      io.log(`stack delete-branch: deleted ${branch} on GitHub`);
      return 0;
    }
    // The stacked PRs move to the base of the branch's own PR, else main.
    const base = (await ownBase(branch, gh)) ?? 'main';
    io.error(
      [
        `stack delete-branch: refusing to delete ${branch}: GitHub would close the open PRs stacked on it. Retarget them first, then run again:`,
        ...stacked.map(
          (pr) =>
            `  #${pr.number} (${pr.headRefName}): gh pr edit ${pr.number} --base ${base}`,
        ),
      ].join('\n'),
    );
    return 1;
  } catch (error) {
    if (!(error instanceof BodyError)) throw error;
    io.error(`stack delete-branch: ${error.message}`);
    return 1;
  }
}

/** The repo's default branch on GitHub. */
async function defaultBranch(gh: Gh): Promise<string> {
  const result = await run(gh, ['api', 'repos/{owner}/{repo}']);
  const parsed: unknown =
    result.code === 0 ? JSON.parse(result.stdout) : undefined;
  if (!isRecord(parsed) || typeof parsed.default_branch !== 'string')
    throw new BodyError(
      `gh api repos/{owner}/{repo}: no default branch (${result.stderr.trim()})`,
    );
  return parsed.default_branch;
}

/** The base of the newest PR whose head is `branch`, in any state. */
async function ownBase(branch: string, gh: Gh): Promise<string | undefined> {
  const result = await run(gh, [
    'pr',
    'list',
    '--head',
    branch,
    '--state',
    'all',
    '--json',
    'number,baseRefName',
  ]);
  const parsed: unknown =
    result.code === 0 ? JSON.parse(result.stdout) : undefined;
  if (!Array.isArray(parsed)) return undefined;
  const newest = parsed
    .filter(isRecord)
    .filter(
      (pr) =>
        typeof pr.number === 'number' &&
        typeof pr.baseRefName === 'string' &&
        pr.baseRefName !== '',
    )
    .toSorted((a, b) => Number(b.number) - Number(a.number))[0];
  return typeof newest?.baseRefName === 'string'
    ? newest.baseRefName
    : undefined;
}

export function parseDeleteArgs(
  args: readonly string[],
): { branch: string; repo: string | undefined } | undefined {
  const [branch, flag, repo, ...extra] = args;
  if (branch === undefined || !BRANCH.test(branch) || extra.length > 0)
    return undefined;
  if (flag === undefined) return { branch, repo: undefined };
  return flag === '--repo' && repo !== undefined && REPO.test(repo)
    ? { branch, repo }
    : undefined;
}
