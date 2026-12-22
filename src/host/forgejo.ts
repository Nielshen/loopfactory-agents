/**
 * Forgejo 15 behind `DescriptionHost`, over its REST API (`forgejo-api.ts`).
 * What its answers look like is pinned by `forgejo-contract.test.ts`, which
 * runs against a fake and, when asked, against a real server.
 */
import { exec, isRecord } from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type { Description, DescriptionHost } from './code-host.ts';
import { everyPage, ok, request } from './forgejo-api.ts';
import type { Server } from './forgejo-api.ts';

/** What Forgejo answers when no pull request belongs to a commit; a repo it does not show reads otherwise. */
const NO_PR = 'pull request does not exist';

export function forgejoHost(server: Server): DescriptionHost {
  const pulls = `repos/${server.repo}/pulls`;
  // The API filters a list by state only, so the open ones are read once until a write.
  let known: Promise<Description[]> | undefined;
  const open = async (): Promise<Description[]> => {
    known ??= listed(server, 'open');
    return known;
  };
  const pullRequest = async (
    ref: number | string | undefined,
    only?: 'open',
  ): Promise<Description | undefined> => {
    if (typeof ref === 'number') return byNumber(server, ref);
    const branch = ref ?? (await checkedOut(server));
    if (branch === '') return undefined;
    const [taken, ...others] = ofBranch(await open(), branch);
    if (others.length > 0)
      server.warn?.(
        `${branch} has several open PRs; taking #${taken?.number ?? 0}, not ${others.map((pr) => `#${pr.number}`).join(', ')}`,
      );
    if (taken !== undefined || only === 'open') return taken;
    return ofBranch(await listed(server, 'closed', branch), branch)[0];
  };
  return {
    pullRequest: async (ref, _fields, only) => pullRequest(ref, only),
    currentTitle: async () => (await pullRequest(undefined, 'open'))?.title,
    pullRequestsOnto: async (branch) =>
      (await open()).filter((pr) => pr.baseRefName === branch),
    pullRequestsForCommit: async (sha) => {
      const path = `repos/${server.repo}/commits/${sha}/pull`;
      const answer = await request(server, 'GET', path);
      if (answer.status === 404 && answer.message.includes(NO_PR)) return [];
      return [described(path, ok(answer).body).number];
    },
    editPullRequest: async (number, change) => {
      known = undefined;
      ok(await request(server, 'PATCH', `${pulls}/${number}`, change));
    },
    discussion: async (pr) => Promise.resolve(pr.url),
  };
}

/** The PRs whose head is `branch`, the newest first. */
function ofBranch(
  prs: readonly Description[],
  branch: string,
): readonly Description[] {
  return prs
    .filter((pr) => pr.headRefName === branch)
    .toSorted((a, b) => b.number - a.number);
}

async function byNumber(
  server: Server,
  number: number,
): Promise<Description | undefined> {
  const repo = `repos/${server.repo}`;
  const path = `${repo}/pulls/${number}`;
  const answer = await request(server, 'GET', path);
  if (answer.status !== 404) return described(path, ok(answer).body);
  // The same answer as for a repo the token may not see: that one is no "none".
  ok(await request(server, 'GET', repo));
  return undefined;
}

/**
 * The PRs of a state from branches of the repo itself: a fork's branch may
 * carry the name of one here. Forgejo lists the newest first, so with
 * `branch` reading stops at the page that has its newest one.
 */
async function listed(
  server: Server,
  state: 'closed' | 'open',
  branch?: string,
): Promise<Description[]> {
  const path = `repos/${server.repo}/pulls`;
  const entries = await everyPage(server, path, {
    query: `state=${state}&`,
    ...(branch === undefined
      ? {}
      : {
          until: (entry) =>
            !fromFork(entry) && described(path, entry).headRefName === branch,
        }),
  });
  return entries
    .filter((entry) => !fromFork(entry))
    .map((entry) => described(path, entry));
}

function fromFork(entry: Record<string, unknown>): boolean {
  const { head, base } = entry;
  return isRecord(head) && isRecord(base) && head.repo_id !== base.repo_id;
}

/** Forgejo's pull request in the words of the seam. */
function described(path: string, value: unknown): Description {
  const pr = isRecord(value) ? value : {};
  const text = (field: string, found: unknown): string => {
    if (typeof found === 'string') return found;
    throw new HostError(`GET ${path}`, `returned an invalid PR (${field})`);
  };
  if (typeof pr.number !== 'number')
    throw new HostError(`GET ${path}`, 'returned an invalid PR (number)');
  const branch = (side: unknown): unknown =>
    // `ref` turns into `refs/pull/<n>/head` when the branch is deleted.
    isRecord(side) ? side.label : undefined;
  const state = text('state', pr.state).toUpperCase();
  return {
    number: pr.number,
    url: text('html_url', pr.html_url),
    state: pr.merged === true ? 'MERGED' : state,
    title: text('title', pr.title),
    body: text('body', pr.body),
    baseRefName: text('base', branch(pr.base)),
    headRefName: text('head', branch(pr.head)),
  };
}

/** The branch of the checkout; empty on a detached HEAD. */
async function checkedOut({ cwd, env }: Server): Promise<string> {
  const result = await exec(['git', 'branch', '--show-current'], { cwd, env });
  return result.code === 0 ? result.stdout.trim() : '';
}
