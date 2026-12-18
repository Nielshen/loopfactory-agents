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
 * them with the `gh pr edit` that retargets each. `main` and `master` are
 * never deleted. The local branch is left alone.
 *
 * Exit codes: 0 deleted; 1 refused or `gh` failed; 2 usage error.
 */
import type { Io } from '../check.ts';
import { deleteBranchUnlessStacked, pullRequest } from '../handoff/gh.ts';
import { BodyError } from '../handoff/sections.ts';
import type { Env } from '../worktree.ts';

const USAGE =
  'usage: loopfactory stack delete-branch <branch> [--repo <owner/name>]';
const PROTECTED = new Set(['main', 'master', 'HEAD']);
const BRANCH = /^[\w.][\w./-]*$/;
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
  if (PROTECTED.has(branch)) {
    io.error(`stack delete-branch: ${branch} is never deleted`);
    return 1;
  }
  const gh = {
    cwd,
    env: options.repo === undefined ? env : { ...env, GH_REPO: options.repo },
  };
  try {
    const stacked = await deleteBranchUnlessStacked(branch, gh);
    if (stacked.length === 0) {
      io.log(`stack delete-branch: deleted ${branch} on GitHub`);
      return 0;
    }
    // The stacked PRs move to the base of the branch's own PR, else main.
    const base = (await pullRequest(branch, gh))?.baseRefName || 'main';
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
