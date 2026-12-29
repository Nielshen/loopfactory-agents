/**
 * Forgejo 15 behind `CodeHost`, over its REST API (`forgejo-api.ts`). What its
 * answers look like is pinned by `forgejo-contract.test.ts` and
 * `forgejo-stack.test.ts`, which run against a fake and, when asked, against a
 * real server.
 */
import { exec, isRecord } from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type {
  Field,
  ForgejoHost,
  Landing,
  PullRequest,
  User,
} from './code-host.ts';
import { pushersOf } from './forgejo-activity.ts';
import { NoAnswer, everyPage, ok, request, userOf } from './forgejo-api.ts';
import type { Server } from './forgejo-api.ts';
import { checksOf } from './forgejo-checks.ts';

/** What Forgejo answers when no pull request belongs to a commit; a repo it does not show reads otherwise. */
const NO_PR = 'pull request does not exist';
/** Forgejo's draft: a title that starts so, in any letter case (its default setting), once or more. */
const DRAFT = /^(?:\s*(?:WIP:|\[WIP\]))+\s*/i;
/** The fields that take more requests than the PR's own. */
const JUDGED: ReadonlySet<Field> = new Set<Field>([
  'checks',
  'checkCount',
  'mergeable',
  'mergeStateStatus',
]);
/** Forgejo works out in the background whether a PR merges, and says no until then. */
const MERGEABLE_TRIES = 10;
const MERGEABLE_POLL_MS = 1000;

export function forgejoHost(server: Server): ForgejoHost {
  const repo = `repos/${server.repo}`;
  const pulls = `${repo}/pulls`;
  // The API filters a list by state only, so each is read once until a write.
  const lists = new Map<string, Promise<PullRequest[]>>();
  const list = async (state: 'closed' | 'open'): Promise<PullRequest[]> => {
    const known = lists.get(state) ?? listed(server, state);
    lists.set(state, known);
    return known;
  };
  let landed: Promise<Landing> | undefined;
  /** The same for the whole run: what a status says counts by it too. */
  const land = async (): Promise<Landing> => {
    landed ??= landing(server);
    return landed;
  };
  const write = async (
    ...[method, path, body, timeoutMs]: Write
  ): Promise<unknown> => {
    lists.clear();
    return ok(await request(server, method, path, body, timeoutMs)).body;
  };
  const find = async (
    ref: number | string | undefined,
    only?: 'open',
  ): Promise<PullRequest | undefined> => {
    if (typeof ref === 'number') return byNumber(server, ref);
    const branch = ref ?? (await checkedOut(server));
    if (branch === '') return undefined;
    const [taken, ...others] = ofBranch(await list('open'), branch);
    if (others.length > 0)
      server.warn?.(
        `${branch} has several open PRs; taking #${taken?.number ?? 0}, not ${others.map((pr) => `#${pr.number}`).join(', ')}`,
      );
    if (taken !== undefined || only === 'open') return taken;
    return ofBranch(await listed(server, 'closed', branch), branch)[0];
  };
  return {
    name: 'Forgejo',
    pullRequest: async (ref, fields, only) => {
      const pr = await find(ref, only);
      return pr !== undefined && fields.some((field) => JUDGED.has(field))
        ? judged(server, pr.number, land)
        : pr;
    },
    currentTitle: async () => (await find(undefined, 'open'))?.title,
    openUrlOf: async (branch) => (await find(branch, 'open'))?.url,
    pullRequestsOf: async (branch) => [
      ...ofBranch(await list('open'), branch),
      ...ofBranch(await list('closed'), branch),
    ],
    pullRequestsOnto: async (branch) =>
      (await list('open')).filter((pr) => pr.baseRefName === branch),
    pullRequestsForCommit: async (sha) => {
      const path = `${repo}/commits/${sha}/pull`;
      const answer = await request(server, 'GET', path);
      if (answer.status === 404 && answer.message.includes(NO_PR)) return [];
      return [described(path, ok(answer).body).number];
    },
    openPullRequest: async ({ isDraft, title, ...rest }) => {
      const pr = { ...rest, title: isDraft ? `WIP: ${title}` : title };
      return described(pulls, await write('POST', pulls, pr)).url;
    },
    markReady: async (number) => {
      const { state, title } = await mustRead(server, number);
      const path = `${pulls}/${number}`;
      if (state !== 'OPEN') throw new HostError(path, `it is ${state}`);
      await write('PATCH', path, { title: title.replace(DRAFT, '') });
    },
    editPullRequest: async (number, change) => {
      await write('PATCH', `${pulls}/${number}`, change);
    },
    mergePullRequest: async (number, head, timeoutMs) => {
      const { deletesBranch } = await repoSettings(server);
      const merge = {
        Do: 'squash',
        head_commit_id: head,
        delete_branch_after_merge: deletesBranch,
      };
      try {
        await write('POST', `${pulls}/${number}/merge`, merge, timeoutMs);
      } catch (error) {
        if (error instanceof NoAnswer) return 'timed out';
        // It deletes the branch after the merge: a refusal may be of that alone.
        const now = await byNumber(server, number).catch(() => undefined);
        if (now?.state !== 'MERGED' || now.headRefOid !== head) throw error;
      }
      return 'accepted';
    },
    deleteBranch: async (branch) => {
      await write('DELETE', `${repo}/branches/${encodeURIComponent(branch)}`);
    },
    defaultBranch: async () => (await repoSettings(server)).defaultBranch,
    discussion: async (pr) => Promise.resolve(pr.url),
    landing: land,
    authorOf: async (number) => {
      const path = `${pulls}/${number}`;
      const { body } = ok(await request(server, 'GET', path));
      return userOf(path, isRecord(body) ? body.user : undefined);
    },
    pushersOf: async (branch, head) => pushersOf(server, branch, head),
    cancelScheduledMerge: async (number) => {
      const path = `${pulls}/${number}/merge`;
      const answer = await request(server, 'DELETE', path);
      if (answer.status === 404) return false;
      ok(answer);
      return true;
    },
  };
}

/** The PRs whose head is `branch`, the newest first; a fork's branch may carry the same name. */
function ofBranch(
  prs: readonly PullRequest[],
  branch: string,
): readonly PullRequest[] {
  return prs
    .filter((pr) => isOf(pr, branch))
    .toSorted((a, b) => b.number - a.number);
}

/** PR `number` with its checks, once the server knows whether it merges. */
async function judged(
  server: Server,
  number: number,
  land: () => Promise<Landing>,
): Promise<PullRequest> {
  const { sleep = Bun.sleep } = server;
  let pr = await mustRead(server, number);
  const unsure = (): boolean =>
    pr.state === 'OPEN' && !pr.isDraft && pr.mergeable !== 'MERGEABLE';
  for (let tries = 1; unsure() && tries < MERGEABLE_TRIES; tries += 1) {
    await sleep(MERGEABLE_POLL_MS);
    pr = await mustRead(server, number);
  }
  // Its base may even be gone, and with it what that requires.
  if (pr.state !== 'OPEN' || unsure())
    return { ...pr, checks: 'failure', mergeStateStatus: 'DIRTY' };
  const found = await checksOf(server, pr, await land());
  const clean = found.checks === 'success' && !pr.isDraft;
  return { ...pr, ...found, mergeStateStatus: clean ? 'CLEAN' : 'BLOCKED' };
}

async function mustRead(server: Server, number: number): Promise<PullRequest> {
  const pr = await byNumber(server, number);
  if (pr !== undefined) return pr;
  const path = `repos/${server.repo}/pulls/${number}`;
  throw new HostError(`GET ${path}`, 'there is no such PR');
}

async function byNumber(
  server: Server,
  number: number,
): Promise<PullRequest | undefined> {
  const repo = `repos/${server.repo}`;
  const path = `${repo}/pulls/${number}`;
  const answer = await request(server, 'GET', path);
  if (answer.status !== 404) return described(path, ok(answer).body);
  // The same answer as for a repo the token may not see: that one is no "none".
  ok(await request(server, 'GET', repo));
  return undefined;
}

/**
 * The PRs of a state, those of forks too: they can be stacked on a branch
 * here. Forgejo lists the newest first, so with `branch` reading stops at the
 * page that has its newest one. One that the server could not load is an
 * error, since it may be the one that matters.
 */
async function listed(
  server: Server,
  state: 'closed' | 'open',
  branch?: string,
): Promise<PullRequest[]> {
  const path = `repos/${server.repo}/pulls`;
  const entries = await everyPage(server, path, {
    query: `state=${state}&`,
    noHoles: true,
    ...(branch === undefined
      ? {}
      : { until: (entry) => isOf(described(path, entry), branch) }),
  });
  return entries.map((entry) => described(path, entry));
}

function isOf(pr: PullRequest, branch: string): boolean {
  return !pr.isCrossRepository && pr.headRefName === branch;
}

/** Forgejo's pull request in the words of the seam; its checks are read apart. */
function described(path: string, value: unknown): PullRequest {
  const pr = isRecord(value) ? value : {};
  const head = isRecord(pr.head) ? pr.head : {};
  const base = isRecord(pr.base) ? pr.base : {};
  const invalid = (field: string): HostError =>
    new HostError(`GET ${path}`, `returned an invalid PR (${field})`);
  const text = (field: string, found: unknown): string => {
    if (typeof found === 'string') return found;
    throw invalid(field);
  };
  const { number, merged, draft } = pr;
  if (typeof number !== 'number') throw invalid('number');
  if (typeof merged !== 'boolean') throw invalid('merged');
  if (typeof draft !== 'boolean') throw invalid('draft');
  const squash = text('merge_commit_sha', pr.merge_commit_sha ?? '');
  return {
    number,
    url: text('html_url', pr.html_url),
    state: merged ? 'MERGED' : text('state', pr.state).toUpperCase(),
    title: text('title', pr.title),
    body: text('body', pr.body),
    isDraft: draft,
    // `flow` marks a PR pushed without a branch (AGit), which anyone who reads the repo can do.
    isCrossRepository:
      typeof head.repo_id !== 'number' ||
      head.repo_id !== base.repo_id ||
      (pr.flow ?? 0) !== 0,
    // `ref` turns into `refs/pull/<n>/head` when the branch is deleted.
    baseRefName: text('base', base.label),
    headRefName: text('head', head.label),
    headRefOid: text('head.sha', head.sha),
    mergeable: pr.mergeable === true ? 'MERGEABLE' : 'CONFLICTING',
    mergeStateStatus: 'UNKNOWN',
    mergeCommit: merged && squash !== '' ? squash : undefined,
    checks: 'pending',
    checkCount: 0,
  };
}

/**
 * Whose work may land: the members of the organisation that owns the repo, or
 * its owner alone, and of them only `trustedAccounts` when it names anyone.
 */
async function landing(server: Server): Promise<Landing> {
  const { isPrivate, hasActions, owner } = await repoSettings(server);
  const org = `orgs/${encodeURIComponent(owner.login)}`;
  const answer = await request(server, 'GET', org);
  const ofUser = answer.status === 404;
  if (!ofUser) ok(answer);
  const path = `${org}/members`;
  const members = ofUser ? [owner] : await everyPage(server, path);
  const ids = new Set(members.map((member) => userOf(path, member).id));
  const { trustedAccounts = [] } = server;
  return {
    isPrivate,
    hasActions,
    refusal: ({ id }) => {
      if (!ids.has(id))
        return 'is no member of the organisation that owns the repo';
      return trustedAccounts.length === 0 || trustedAccounts.includes(id)
        ? undefined
        : 'is not in trustedAccounts of harness.config.ts, which takes Forgejo user IDs here';
    },
  };
}

async function repoSettings(server: Server): Promise<RepoSettings> {
  const path = `repos/${server.repo}`;
  const { body } = ok(await request(server, 'GET', path));
  if (!isRecord(body) || typeof body.default_branch !== 'string')
    throw new HostError(`GET ${path}`, 'returned an invalid repo');
  return {
    defaultBranch: body.default_branch,
    deletesBranch: body.default_delete_branch_after_merge === true,
    isPrivate: body.private === true,
    hasActions: body.has_actions === true,
    owner: userOf(path, body.owner),
  };
}

/** The branch of the checkout; empty on a detached HEAD. */
async function checkedOut({ cwd, env }: Server): Promise<string> {
  const result = await exec(['git', 'branch', '--show-current'], { cwd, env });
  return result.code === 0 ? result.stdout.trim() : '';
}

type Write = [
  method: 'DELETE' | 'PATCH' | 'POST',
  path: string,
  body?: unknown,
  timeoutMs?: number,
];

interface RepoSettings {
  readonly defaultBranch: string;
  /** The repo's setting that a merge deletes the head branch. */
  readonly deletesBranch: boolean;
  readonly isPrivate: boolean;
  readonly hasActions: boolean;
  readonly owner: User;
}
