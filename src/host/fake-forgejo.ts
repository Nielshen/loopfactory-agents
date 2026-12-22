/**
 * Test helper: a Forgejo server in this process with one user, answering the
 * few calls the client and `forgejo-contract.test.ts` make, in the shapes
 * version 15.0.13 answers. The contract test keeps it honest: the same cases
 * run against a real server when asked.
 */
import { createHash } from 'node:crypto';
import { isRecord } from '../check/shared.ts';

const NOT_FOUND = "The target couldn't be found.";

/** Starts the fake; `pageCap` is the most entries it puts on a page, whatever is asked for. */
export function fakeForgejo(token: string, pageCap = 50): FakeForgejo {
  const repos = new Map<string, Repo>();
  /** Old names of renamed repos. */
  const moved = new Map<string, string>();
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const url = new URL(request.url);
      const path = url.pathname.replace('/api/v1/', '');
      requests.push(`${request.method} ${path}${url.search}`);
      if (path === 'repos/octo/proxied')
        return new Response('<html>\u001b[2Jbad gateway</html>', {
          status: 502,
        });
      const sent = request.headers.get('authorization')?.replace('token ', '');
      if (sent !== token)
        return failed(401, `access token does not exist [sha: ${sent ?? ''}]`);
      const text = await request.text();
      const json: unknown = text === '' ? {} : JSON.parse(text);
      const body = isRecord(json) ? json : {};
      return answer(request.method, path, url.searchParams, body);
    },
  });
  const url = `http://127.0.0.1:${server.port ?? 0}`;

  function answer(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, unknown>,
  ): Response {
    if (path === 'user') return Response.json({ login: 'octo' });
    if (path === 'user/repos') {
      const repo = { id: repos.size + 1, branches: new Set(['main']) };
      repos.set(`octo/${String(body.name)}`, { ...repo, pulls: [] });
      return Response.json({}, { status: 201 });
    }
    const [, name = '', rest = ''] =
      /^repos\/([^/]+\/[^/]+)\/?(.*)$/.exec(path) ?? [];
    const target = moved.get(name);
    if (target !== undefined)
      return new Response('<a href="/">Moved Permanently</a>.', {
        status: 301,
        headers: { location: `/api/v1/repos/${target}/${rest}` },
      });
    const repo = repos.get(name);
    if (repo === undefined) return failed(404, NOT_FOUND);
    if (rest === '') return ofRepo(method, name, repo, body);
    return inRepo({ method, name, repo, rest, query, body });
  }

  function ofRepo(
    method: string,
    name: string,
    repo: Repo,
    body: Record<string, unknown>,
  ): Response {
    if (method === 'DELETE') {
      repos.delete(name);
      return new Response(undefined, { status: 204 });
    }
    if (method === 'PATCH') {
      const next = `octo/${String(body.name)}`;
      repos.delete(name);
      repos.set(next, repo);
      moved.set(name, next);
    }
    return Response.json({ full_name: name });
  }

  function inRepo(call: Call): Response {
    const { method, name, repo, rest, query, body } = call;
    const shown = (pull: Pull): unknown => shape(pull, repo, `${url}/${name}`);
    const [kind = '', key = '', action = ''] = rest.split('/');
    if (kind === 'contents') {
      repo.branches.add(String(body.new_branch));
      const sha = commitOf(String(body.new_branch));
      return Response.json({ commit: { sha } }, { status: 201 });
    }
    if (kind === 'branches') {
      repo.branches.delete(decodeURIComponent(key));
      return new Response(undefined, { status: 204 });
    }
    if (kind === 'commits') {
      const pull = repo.pulls.find((entry) => entry.squash === key);
      return pull === undefined
        ? failed(404, 'pull request does not exist [id: 0, issue_id: 0]')
        : Response.json(shown(pull));
    }
    if (key === '' && method === 'POST') {
      const pull: Pull = {
        number: repo.pulls.length + 1,
        state: 'open',
        head: String(body.head),
        base: String(body.base),
        title: String(body.title),
        body: String(body.body),
      };
      repo.pulls.push(pull);
      return Response.json(shown(pull), { status: 201 });
    }
    if (key === '') return page(repo.pulls, query, shown);
    const pull = repo.pulls[Number(key) - 1];
    if (pull === undefined) return failed(404, NOT_FOUND);
    if (action === 'merge') {
      pull.state = 'closed';
      pull.squash = commitOf(`squash ${name} ${key}`);
      return new Response('', { status: 200 });
    }
    if (method === 'PATCH') {
      Object.assign(pull, body);
      return Response.json(shown(pull), { status: 201 });
    }
    return Response.json(shown(pull));
  }

  function page(
    pulls: readonly Pull[],
    query: URLSearchParams,
    shown: (pull: Pull) => unknown,
  ): Response {
    const state = query.get('state');
    const all = pulls
      .filter((pull) => state === 'all' || pull.state === state)
      .toReversed();
    const size = Math.min(Number(query.get('limit') ?? 30), pageCap);
    const from = (Number(query.get('page') ?? 1) - 1) * size;
    const entries = all
      .slice(from, from + size)
      // What Forgejo lists for a PR it cannot load.
      .map((pull) => (pull.title === 'broken' ? undefined : shown(pull)));
    return Response.json(entries, {
      headers: { 'x-total-count': String(all.length) },
    });
  }

  return {
    url,
    requests,
    stop: async () => server.stop(true),
    /** A PR from a fork, which the API of one user cannot make. */
    addForkPull: (name, head, base) => {
      repos.get(name)?.pulls.push({
        number: (repos.get(name)?.pulls.length ?? 0) + 1,
        state: 'open',
        head,
        base,
        title: 'feat: from a fork',
        body: '',
        fork: true,
      });
    },
  };
}

function shape(pull: Pull, repo: Repo, address: string): unknown {
  const { number, state, title, body, head, base, squash } = pull;
  return {
    number,
    state,
    title,
    body,
    draft: /^(?:WIP:|\[WIP\])/i.test(title),
    merged: squash !== undefined,
    ...(squash === undefined ? {} : { merge_commit_sha: squash }),
    html_url: `${address}/pulls/${number}`,
    base: { label: base, ref: base, repo_id: repo.id },
    head: {
      label: head,
      ref: repo.branches.has(head) ? head : `refs/pull/${number}/head`,
      sha: commitOf(head),
      repo_id: pull.fork === true ? 99 : repo.id,
    },
  };
}

function commitOf(text: string): string {
  return createHash('sha1').update(text).digest('hex');
}

function failed(status: number, message: string): Response {
  return Response.json({ message, url: '/api/swagger' }, { status });
}

export interface FakeForgejo {
  readonly url: string;
  /** Every request as `<method> <path below the API>`. */
  readonly requests: readonly string[];
  readonly stop: () => Promise<void>;
  readonly addForkPull: (repo: string, head: string, base: string) => void;
}

interface Call {
  readonly method: string;
  readonly name: string;
  readonly repo: Repo;
  /** The path below the repo. */
  readonly rest: string;
  readonly query: URLSearchParams;
  readonly body: Record<string, unknown>;
}

interface Repo {
  readonly id: number;
  readonly branches: Set<string>;
  readonly pulls: Pull[];
}

interface Pull {
  readonly number: number;
  state: 'open' | 'closed';
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly fork?: boolean;
  /** The commit of a merged PR. */
  squash?: string;
}
