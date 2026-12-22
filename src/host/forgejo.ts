/**
 * Forgejo 15 behind `DescriptionHost`, over its REST API with `fetch`. What
 * its answers look like is pinned by `forgejo-contract.test.ts`, which runs
 * against a fake and, when asked, against a real server.
 *
 * The token (`FORGEJO_TOKEN`) is a header of these requests and nothing else:
 * no argument, no child's environment, no file. Redirects are not followed,
 * and it is cut from every answer before a message shows one, since Forgejo
 * repeats a token it does not know in its refusal.
 */
import {
  FORGEJO_TOKEN,
  GH_TIMEOUT_MS,
  exec,
  isRecord,
} from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type { Description, DescriptionHost } from './code-host.ts';

/** The most a page holds by default; a server may give fewer. */
const PAGE = 50;
/** What Forgejo answers when no pull request belongs to a commit; a repo it does not show reads otherwise. */
const NO_PR = 'pull request does not exist';

export function forgejoHost(server: Server): DescriptionHost {
  const pulls = `repos/${server.repo}/pulls`;
  // The API filters a list by state only, so each is read once per run.
  const lists = new Map<string, Promise<Description[]>>();
  const list = async (state: 'open' | 'closed'): Promise<Description[]> => {
    const known = lists.get(state) ?? everyPage(server, state);
    lists.set(state, known);
    return known;
  };
  const ofBranch = async (branch: string): Promise<Description | undefined> => {
    for (const state of ['open', 'closed'] as const) {
      const [newest] = (await list(state))
        .filter((pr) => pr.headRefName === branch)
        .toSorted((a, b) => b.number - a.number);
      if (newest !== undefined) return newest;
    }
    return undefined;
  };
  const pullRequest = async (
    ref: number | string | undefined,
  ): Promise<Description | undefined> => {
    if (typeof ref === 'number') return byNumber(server, ref);
    const branch = ref ?? (await checkedOut(server));
    return branch === '' ? undefined : ofBranch(branch);
  };
  return {
    pullRequest,
    currentTitle: async () => (await pullRequest(undefined))?.title,
    pullRequestsOnto: async (branch) =>
      (await list('open')).filter((pr) => pr.baseRefName === branch),
    pullRequestsForCommit: async (sha) => {
      const path = `repos/${server.repo}/commits/${sha}/pull`;
      const answer = await request(server, 'GET', path);
      if (answer.status === 404 && answer.message.includes(NO_PR)) return [];
      return [described(path, ok(path, answer).body).number];
    },
    editPullRequest: async (number, change) => {
      lists.clear();
      const path = `${pulls}/${number}`;
      ok(path, await request(server, 'PATCH', path, change));
    },
    discussion: async (pr) => Promise.resolve(pr.url),
  };
}

async function byNumber(
  server: Server,
  number: number,
): Promise<Description | undefined> {
  const repo = `repos/${server.repo}`;
  const path = `${repo}/pulls/${number}`;
  const answer = await request(server, 'GET', path);
  if (answer.status !== 404) return described(path, ok(path, answer).body);
  // The same answer as for a repo the token may not see: that one is no "none".
  ok(repo, await request(server, 'GET', repo));
  return undefined;
}

/** Every PR of a state, page by page, until all that the server counts are read. */
async function everyPage(
  server: Server,
  state: 'open' | 'closed',
): Promise<Description[]> {
  const found = new Map<number, Description>();
  // Counted by what came, not by pages: a server may give fewer than asked for.
  const seen = new Set<number>();
  const path = `repos/${server.repo}/pulls`;
  for (let page = 1; ; page += 1) {
    const query = `?state=${state}&limit=${PAGE}&page=${page}`;
    const answer = ok(path, await request(server, 'GET', `${path}${query}`));
    if (!Array.isArray(answer.body))
      throw new HostError(`GET ${path}`, 'returned an invalid PR list');
    const before = seen.size;
    for (const entry of answer.body) {
      const pr = described(path, entry);
      seen.add(pr.number);
      // A fork's branch may carry the name of one here; it is no part of a stack.
      if (!fromFork(entry)) found.set(pr.number, pr);
    }
    if (seen.size === before || seen.size >= answer.total)
      return [...found.values()];
  }
}

function fromFork(entry: unknown): boolean {
  if (!isRecord(entry) || !isRecord(entry.head) || !isRecord(entry.base))
    return false;
  return entry.head.repo_id !== entry.base.repo_id;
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

function ok(path: string, answer: Answer): Answer {
  if (answer.status >= 200 && answer.status < 300) return answer;
  const { method, status, message } = answer;
  const hint =
    status >= 300 && status < 400
      ? 'the repo has another address now; redirects are not followed'
      : message;
  throw new HostError(`${method} ${path}`, `${status} ${hint}`.trim());
}

/** One request; throws only when there is no answer. */
async function request(
  { api, env }: Server,
  method: 'GET' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<Answer> {
  const token = env[FORGEJO_TOKEN] ?? '';
  if (!/^[\w.~+/=-]+$/.test(token))
    throw new HostError(
      FORGEJO_TOKEN,
      token === '' ? 'not set' : 'not a token',
    );
  const clean = (text: string): string => text.replaceAll(token, '***');
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${api}/${path}`, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(GH_TIMEOUT_MS),
      headers: {
        Accept: 'application/json',
        Authorization: `token ${token}`,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    text = await response.text();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new HostError(`${method} ${path}`, clean(reason));
  }
  const parsed = parseJson(text);
  const said = isRecord(parsed) ? parsed.message : text.split('\n')[0];
  return {
    method,
    status: response.status,
    body: parsed,
    message: clean(typeof said === 'string' ? said : '').slice(0, 300),
    total: Number(response.headers.get('x-total-count') ?? Infinity),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The branch of the checkout; empty on a detached HEAD. */
async function checkedOut({ cwd, env }: Server): Promise<string> {
  const result = await exec(['git', 'branch', '--show-current'], { cwd, env });
  return result.code === 0 ? result.stdout.trim() : '';
}

interface Server {
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The address of the API, up to `/api/v1`. */
  readonly api: string;
  /** `owner/name`. */
  readonly repo: string;
}

interface Answer {
  readonly method: string;
  readonly status: number;
  /** The parsed JSON; undefined when it is none. */
  readonly body: unknown;
  /** What the server says, without the token. */
  readonly message: string;
  /** How many entries a list has over all pages. */
  readonly total: number;
}
