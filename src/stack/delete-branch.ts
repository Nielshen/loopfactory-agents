/**
 * `loopfactory stack delete-branch`: deletes a branch on the server only when no
 * open pull request is stacked on it.
 *
 *   loopfactory stack delete-branch <branch> [--repo <owner/name>]
 *
 * GitHub closes every open PR whose base branch is deleted, and a closed PR
 * cannot be reopened onto a branch that is gone
 * (docs/lessons/2026-12-18-deleted-base-closes-stack.md); Forgejo leaves it
 * open without a base, and it cannot be merged. So the PRs stacked
 * on `<branch>` must be retargeted first; until then this refuses and names
 * them and how to retarget each. `main`, `master` and the
 * repo's default branch are never deleted, and a name git would refuse as a
 * branch (`..`, a leading dot, `.lock`, all digits) is a usage error, so the
 * API path holds one branch ref and nothing else. The local branch is left
 * alone. The PR list and the delete are two calls: a PR opened onto the
 * branch between them is still closed.
 *
 * Exit codes: 0 deleted; 1 refused or the host failed; 2 usage error.
 */
import type { Io } from '../check.ts';
import { DESCRIPTION, HostError } from '../host/code-host.ts';
import type { CodeHost, Description } from '../host/code-host.ts';
import { resolveHost } from '../host/resolve.ts';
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
  try {
    const host = await resolveHost({ cwd, env, repo: options.repo });
    if (PROTECTED.has(branch) || branch === (await host.defaultBranch())) {
      io.error(`stack delete-branch: ${branch} is never deleted`);
      return 1;
    }
    // Forgejo closes the branch's own open PR with it, without a word.
    const closed =
      host.name === 'Forgejo' ? await host.openUrlOf(branch) : undefined;
    const stacked = await deleteBranchUnlessStacked(branch, host);
    if (stacked.length === 0) {
      io.log(
        `stack delete-branch: deleted ${branch} on ${host.name}${closed === undefined ? '' : `; that closes its open PR ${closed}`}`,
      );
      return 0;
    }
    // The stacked PRs move to the base of the branch's own PR, else main.
    const base = (await ownBase(branch, host)) ?? 'main';
    const github = host.name === 'GitHub';
    io.error(
      [
        `stack delete-branch: refusing to delete ${branch}: ${github ? 'GitHub would close the open PRs stacked on it' : 'the open PRs stacked on it would lose their base'}. Retarget them first, then run again:`,
        ...stacked.map(
          (pr) =>
            `  #${pr.number} (${pr.headRefName}): ${github ? `gh pr edit ${pr.number} --base ${base}` : `set the target branch to ${base} on ${pr.url}`}`,
        ),
      ].join('\n'),
    );
    return 1;
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    io.error(`stack delete-branch: ${error.message}`);
    return 1;
  }
}

/**
 * Deletes `branch` on the server unless open PRs are stacked on it, and returns
 * those PRs; empty means it is deleted.
 */
async function deleteBranchUnlessStacked(
  branch: string,
  host: CodeHost,
): Promise<Description[]> {
  const stacked = await host.pullRequestsOnto(branch, DESCRIPTION);
  if (stacked.length === 0) await host.deleteBranch(branch);
  return stacked;
}

/** The base of the newest PR whose head is `branch`, in any state. */
async function ownBase(
  branch: string,
  host: CodeHost,
): Promise<string | undefined> {
  const own = await host
    .pullRequestsOf(branch, ['number', 'baseRefName'])
    .catch(() => []);
  const newest = own
    .filter((pr) => pr.baseRefName !== '')
    .toSorted((a, b) => b.number - a.number)[0];
  return newest?.baseRefName;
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
