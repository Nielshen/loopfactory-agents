/**
 * How `stack merge` finds the pull requests of a stack again once a merge has
 * sent the upper one to `main`: from then on only the stack lists in the two
 * bodies name each other, and the commits tell whether the one holds the
 * other's work.
 */
import { planFileOf } from '../handoff.ts';
import {
  BodyError,
  closingIssueNumbers,
  wrapSection,
} from '../handoff/sections.ts';
import {
  issueOf,
  listedStack,
  mergeStackOrder,
  ownStack,
  placeStack,
  renderStack,
} from '../handoff/stack-section.ts';
import type { CodeHost, Field, PullRequest } from '../host/code-host.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';
import { StackStop } from './merge-git.ts';

/** What is read of a PR that may be the next of a stack. */
const CHILD = [
  'number',
  'state',
  'baseRefName',
  'headRefOid',
  'isCrossRepository',
] as const satisfies readonly Field[];

/**
 * The bodies to write so that the stack list of each of `prs`, which stack on
 * each other from the bottom to the top, names its neighbours right beside it;
 * empty when all do, or for a single one. Stops when a body takes no list.
 */
export async function missingLinks(
  prs: readonly Linked[],
  root: string,
): Promise<Linked[]> {
  if (prs.length < 2) return [];
  const own = prs.map((pr) => pr.number);
  let order: readonly number[] = [];
  for (const pr of prs) order = mergeStackOrder(order, ownStack(pr));
  order = mergeStackOrder(order, own);
  const places = own.map((number) => order.indexOf(number));
  // What the bases say wins over a list, also over an entry between two PRs.
  const stack = [
    ...order.slice(0, Math.min(...places)),
    ...own,
    ...order.slice(Math.max(...places) + 1),
  ];
  const missing: Linked[] = [];
  for (const pr of prs) {
    if (isLinked(pr, own)) continue;
    const links = {
      issue: issueOf(pr.body),
      plan: await planFileOf(pr.headRefName, root),
      top: closingIssueNumbers([pr.body]).length > 0,
    };
    const section = wrapSection('stack', renderStack(stack, pr.number, links));
    const body = placed(pr, section);
    if (body === undefined || !isLinked({ ...pr, body }, own))
      throw new StackStop(
        `the body of #${pr.number} takes no stack section, and without one a run again would not find the stack; the run stops before the merge. Correct its stack markers with loopfactory handoff --body <file> --pr ${pr.number}, then run again.`,
      );
    missing.push({ ...pr, body });
  }
  return missing;
}

/** Whether the list of `pr` names its neighbours in `stack` right beside it. */
function isLinked(pr: Linked, stack: readonly number[]): boolean {
  const listed = listedStack(pr.body);
  const at = listed.indexOf(pr.number);
  const own = stack.indexOf(pr.number);
  return (
    at >= 0 &&
    [-1, 1].every(
      (step) =>
        stack[own + step] === undefined ||
        listed[at + step] === stack[own + step],
    )
  );
}

function placed(pr: Linked, section: string): string | undefined {
  try {
    return placeStack(pr.body.replaceAll('\r\n', '\n'), section);
  } catch (error) {
    if (error instanceof BodyError) return undefined;
    throw error;
  }
}

/**
 * The open PR that was stacked on the merged PR `below` and has the base
 * `main` now, if any.
 */
export async function retargeted(
  below: Merged,
  main: string,
  host: Pick<CodeHost, 'pullRequest' | 'pullRequestsOnto'>,
  repo: Repo,
): Promise<number | undefined> {
  const stack = listedStack(below.body);
  const at = stack.indexOf(below.number);
  const listed = at < 0 ? undefined : stack[at + 1];
  await fetchHead(below, repo);
  if (listed !== undefined) {
    const child = await host.pullRequest(listed, CHILD);
    // Anyone may edit the list: a PR without the merged one's work is not
    // restacked onto it.
    if (
      child?.state === 'OPEN' &&
      child.baseRefName === main &&
      (await holdsSome(below, child.headRefOid, repo))
    )
      return listed;
  }
  // Without the list, a PR that holds all of the merged one's work is on it.
  const found: number[] = [];
  for (const pr of await host.pullRequestsOnto(main, CHILD))
    if (!pr.isCrossRepository && (await holdsAll(below, pr.headRefOid, repo)))
      found.push(pr.number);
  if (found.length > 1)
    throw new StackStop(
      `several open PRs on ${main} hold the work of #${below.number} (${found.map((number) => `#${number}`).join(', ')}), and its stack list does not tell which comes next; name the one to merge`,
    );
  return found[0];
}

/** Fetches the last head of `pr` when the repo lacks it. */
export async function fetchHead(
  pr: Pick<Merged, 'number' | 'headRefOid'>,
  { cwd, env }: Repo,
): Promise<void> {
  const known = await git(
    ['cat-file', '-e', `${pr.headRefOid}^{commit}`],
    cwd,
    env,
  );
  if (known.code === 0) return;
  const args = ['fetch', '--quiet', 'origin', `pull/${pr.number}/head`];
  const fetched = await git(args, cwd, env);
  if (fetched.code !== 0)
    throw new StackStop(
      `git ${args.join(' ')} failed in ${cwd}:\n${fetched.stderr.trim()}`,
    );
}

/**
 * Whether `head` holds a commit of the merged PR `below` itself, perhaps not
 * its last one: one that `main` did not have before the squash.
 */
async function holdsSome(
  below: Merged,
  head: string,
  repo: Repo,
): Promise<boolean> {
  if (below.mergeCommit === undefined) return holdsAll(below, head, repo);
  const shared = await git(
    ['merge-base', '--all', below.headRefOid, head],
    repo.cwd,
    repo.env,
  );
  for (const commit of shared.stdout.split('\n').filter(Boolean))
    if (!(await isAncestor(commit, `${below.mergeCommit}^`, repo))) return true;
  return false;
}

/** Whether `head` holds the whole last head of the merged PR `below`. */
async function holdsAll(
  below: Merged,
  head: string,
  { cwd, env }: Repo,
): Promise<boolean> {
  return isAncestor(below.headRefOid, head, { cwd, env });
}

async function isAncestor(
  commit: string,
  of: string,
  { cwd, env }: Repo,
): Promise<boolean> {
  const args = ['merge-base', '--is-ancestor', commit, of];
  return (await git(args, cwd, env)).code === 0;
}

type Linked = Pick<PullRequest, 'number' | 'body' | 'headRefName'>;
type Merged = Pick<
  PullRequest,
  'number' | 'body' | 'headRefOid' | 'mergeCommit'
>;

interface Repo {
  readonly cwd: string;
  readonly env: Env;
}
