/**
 * Test helper: a Forgejo server in this process, answering the calls the
 * client and the tests make, in the shapes version 15.0.13 answers. It has two
 * users, the owner of everything and one who is in no organisation.
 * `forgejo-contract.test.ts` and `forgejo-stack.test.ts` keep it honest: the
 * same cases run against a real server when asked. Its repos are bare ones
 * below `root`; git reaches them through `gitWith`, not over http.
 */
import { isRecord } from '../check/shared.ts';
import { testTempDirSync } from '../machine/test-temp.ts';
import { PUSHER, bareRepo } from './fake-forgejo-git.ts';
import type { BareRepo } from './fake-forgejo-git.ts';

const NOT_FOUND = "The target couldn't be found.";
const ME: Account = { id: 1, login: 'octo' };
const OTHER: Account = { id: 77, login: 'mallory' };
/** JSON's word for nothing, which this code base does not write. */
const NOTHING: unknown = JSON.parse('null');

/** The one status its Actions post, on a repo with a workflow. */
const JOB = { name: 'check', event: 'pull_request' };

/** Starts the fake; `pageCap` is the most entries it puts on a page, whatever is asked for. */
export function fakeForgejo(
  token: string,
  pageCap = 50,
  otherToken = '',
): FakeForgejo {
  const root = testTempDirSync('fake-forgejo-');
  const repos = new Map<string, Repo>();
  const orgs = new Map<string, Account>();
  /** Old names of renamed repos. */
  const moved = new Map<string, string>();
  const requests: string[] = [];
  let ids = 100;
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
      if (sent !== token && (sent !== otherToken || sent === ''))
        return failed(401, `access token does not exist [sha: ${sent ?? ''}]`);
      const text = await request.text();
      const json: unknown = text === '' ? {} : JSON.parse(text);
      const body = isRecord(json) ? json : {};
      const user = sent === token ? ME : OTHER;
      return answer(request.method, path, url.searchParams, body, user);
    },
  });
  const url = `http://127.0.0.1:${server.port ?? 0}`;

  function answer(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, unknown>,
    user: Account,
  ): Response {
    if (path === 'user') return Response.json(user);
    if (path === 'user/repos') return newRepo(user, body);
    if (path === 'orgs') {
      const org = { id: (ids += 1), login: String(body.username) };
      orgs.set(org.login, org);
      return Response.json(org, { status: 201 });
    }
    const [kind, owner = '', rest = ''] = path.split('/');
    if (kind === 'orgs') {
      const org = orgs.get(owner);
      if (org === undefined) return failed(404, NOT_FOUND);
      if (rest === 'repos') return newRepo(org, body);
      return rest === 'members'
        ? page([ME], query, (member) => member)
        : Response.json(org);
    }
    return ofRepos(method, path, query, body, user);
  }

  function newRepo(owner: Account, body: Record<string, unknown>): Response {
    const name = `${owner.login}/${String(body.name)}`;
    const git = bareRepo(root, name);
    const repo: Repo = {
      id: (ids += 1),
      owner,
      git,
      isPrivate: body.private === true,
      deletesBranch: false,
      pulls: [],
      statuses: [],
      jobs: [],
      runs: [],
      hasWorkflow: false,
      required: new Map(),
      mergers: [],
    };
    repos.set(name, repo);
    return Response.json(settings(name, repo), { status: 201 });
  }

  function ofRepos(
    method: string,
    path: string,
    query: URLSearchParams,
    body: Record<string, unknown>,
    user: Account,
  ): Response {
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
    const branches = repo.git.branches();
    for (const pull of repo.pulls)
      if (follow(repo, pull, branches) && repo.hasWorkflow) {
        for (const run of repo.runs)
          if (run.pull === pull.number && run.status === 'waiting')
            run.status = 'cancelled';
        const by = repo.git.pushes().findLast(({ sha }) => sha === pull.sha);
        startRun(repo, pull, by?.login === OTHER.login ? OTHER : ME);
      }
    return inRepo({ method, name, repo, branches, rest, query, body, user });
  }

  function ofRepo(
    method: string,
    name: string,
    repo: Repo,
    body: Record<string, unknown>,
  ): Response {
    if (method === 'DELETE') {
      repos.delete(name);
      return empty(204);
    }
    if (typeof body.private === 'boolean') repo.isPrivate = body.private;
    if (typeof body.default_delete_branch_after_merge === 'boolean')
      repo.deletesBranch = body.default_delete_branch_after_merge;
    if (typeof body.name === 'string') {
      const next = `${repo.owner.login}/${body.name}`;
      repos.delete(name);
      repos.set(next, repo);
      moved.set(name, next);
    }
    return Response.json(settings(name, repo));
  }

  function inRepo(call: Call): Response {
    const { method, name, repo, branches, rest, body, user } = call;
    const [kind = '', key = '', action = ''] = rest
      .split('/')
      .map(decodeURIComponent);
    if (kind === 'contents') {
      const from = branches.get(String(body.branch)) ?? '';
      if (key.startsWith('.forgejo/workflows/')) repo.hasWorkflow = true;
      const branch = String(body.new_branch ?? body.branch);
      const file = key.replaceAll('/', '-');
      const sha = repo.git.addFile(branch, from, file, user.login);
      return Response.json({ commit: { sha } }, { status: 201 });
    }
    if (kind === 'branches') return ofBranch(call, key);
    if (kind === 'branch_protections') {
      const required = body.status_check_contexts;
      if (method === 'POST' || Array.isArray(required))
        repo.required.set(
          method === 'PATCH' ? key : String(body.rule_name),
          Array.isArray(required) ? required.map(String) : [],
        );
      if (Array.isArray(body.merge_whitelist_usernames))
        repo.mergers = body.merge_whitelist_usernames.map(String);
      return Response.json(body, { status: 201 });
    }
    if (kind === 'statuses') {
      const { target_url: address } = body;
      const posted = post(repo, key, String(body.context), String(body.state), {
        creator: user,
        address: typeof address === 'string' ? address : '',
      });
      return Response.json(statusShown(posted), { status: 201 });
    }
    if (kind === 'commits' && action === 'statuses')
      return page(
        repo.statuses.filter(({ sha }) => sha === key),
        call.query,
        statusShown,
      );
    if (kind === 'collaborators') return empty(204);
    if (kind === 'forks') return newRepo(user, { name: name.split('/')[1] });
    if (kind === 'actions') {
      const runs = repo.runs
        .filter(({ sha }) => sha === call.query.get('head_sha'))
        .map(({ shown, status }) => ({ ...shown, status }));
      const { entries } = cut(key === 'runs' ? runs : repo.jobs, call.query);
      return Response.json({ total_count: 0, workflow_runs: entries });
    }
    if (kind === 'activities')
      return page(repo.git.pushes().toReversed(), call.query, pushShown);
    if (kind === 'commits') {
      const pull = repo.pulls.find((entry) => entry.squash === key);
      return pull === undefined
        ? failed(404, 'pull request does not exist [id: 0, issue_id: 0]')
        : Response.json(shape(pull, repo, branches, `${url}/${name}`));
    }
    return ofPulls(call, key, action);
  }

  function ofBranch(call: Call, branch: string): Response {
    const { method, repo, branches } = call;
    if (method === 'DELETE') {
      if (!branches.has(branch)) return failed(500, 'object does not exist');
      repo.git.deleteBranch(branch);
      return empty(204);
    }
    if (!branches.has(branch)) return failed(404, NOT_FOUND);
    const required = repo.required.get(branch);
    return Response.json({
      name: branch,
      protected: required !== undefined,
      enable_status_check: required !== undefined,
      status_check_contexts: required ?? [],
    });
  }

  function ofPulls(call: Call, key: string, action: string): Response {
    const { method, name, repo, branches, query, body } = call;
    const shown = (pull: Pull): unknown =>
      shape(pull, repo, branches, `${url}/${name}`);
    if (key === '' && method === 'POST') {
      const { head, base, title, body: text } = body;
      const [owner = '', branch] = String(head).split(':');
      if (branch !== undefined && repos.has(`${owner}/${name.split('/')[1]}`)) {
        const from = { head: branch, base: String(base), fork: true };
        const pull = newPull(repo, { ...from, title: String(title) });
        return Response.json(shown(pull), { status: 201 });
      }
      const sha = branches.get(String(head));
      if (sha === undefined || !branches.has(String(base)))
        return failed(404, NOT_FOUND);
      const same = repo.pulls.some(
        (pull) =>
          pull.state === 'open' && pull.head === head && pull.base === base,
      );
      if (same)
        return failed(409, 'pull request already exists for these targets');
      const pull = newPull(repo, {
        head: String(head),
        base: String(base),
        title: String(title),
        body: String(text),
      });
      follow(repo, pull, branches);
      if (repo.hasWorkflow) startRun(repo, pull, call.user);
      return Response.json(shown(pull), { status: 201 });
    }
    if (key === '') {
      const state = query.get('state');
      const pulls = repo.pulls
        .filter((pull) => state === 'all' || pull.state === state)
        .toReversed();
      // What Forgejo lists for a PR it cannot load.
      return page(pulls, query, (pull) =>
        pull.title === 'broken' ? undefined : shown(pull),
      );
    }
    const pull = repo.pulls[Number(key) - 1];
    if (pull === undefined) return failed(404, NOT_FOUND);
    if (action === 'merge' && method === 'DELETE') {
      if (pull.scheduler === undefined) return failed(404, NOT_FOUND);
      const { login } = call.user;
      const mayMerge =
        repo.mergers.length === 0 || repo.mergers.includes(login);
      if (login !== pull.scheduler && !mayMerge)
        return failed(403, 'No permission to cancel');
      pull.scheduler = undefined;
      return empty(204);
    }
    if (action === 'merge' && body.merge_when_checks_succeed === true) {
      // Even with green checks: Forgejo looks at them when the next one comes.
      pull.scheduler = call.user.login;
      return empty(201);
    }
    if (action === 'merge') return merge(call, pull);
    if (method === 'PATCH') {
      const { title, body: text, base, state } = body;
      if (typeof title === 'string') pull.title = title;
      if (typeof text === 'string') pull.body = text;
      if (typeof base === 'string') pull.base = base;
      if (state === 'closed' || state === 'open') pull.state = state;
      if (state === 'open' && repo.hasWorkflow) startRun(repo, pull, call.user);
      return Response.json(shown(pull), { status: 201 });
    }
    return Response.json(shown(pull));
  }

  function post(
    repo: Repo,
    sha: string,
    context: string,
    status: string,
    by: Pick<Status, 'creator' | 'address'>,
  ): Status {
    const at = { id: (ids += 1), created: new Date().toISOString() };
    const posted = { ...at, sha, context, status, ...by };
    repo.statuses.unshift(posted);
    return posted;
  }

  /** A run of the one workflow for `pull`, with its job, that waits for a runner. */
  function startRun(repo: Repo, pull: Pull, by: Account): void {
    const { number, sha, base } = pull;
    const about = { number: repo.runs.length + 1, pull: number, sha };
    const run: Run = { ...about, status: 'waiting' };
    const payload = { number, pull_request: { base: { ref: base } } };
    repo.runs.unshift(run);
    run.shown = {
      index_in_repo: run.number,
      workflow_id: 'check.yml',
      trigger_event: JOB.event,
      event_payload: JSON.stringify(payload),
      trigger_user: by,
      commit_sha: sha,
    };
    say(repo, run, 'pending');
  }

  /** What Actions post of the job of `run`. */
  function say(repo: Repo, { sha, number }: Run, status: string): void {
    const { name, event } = JOB;
    post(repo, sha, `${name} / ${name} (${event})`, status, {
      creator: NOTHING,
      address: `/x/app/actions/runs/${number}/jobs/0`,
    });
  }

  /** The run that waits longest ends with `status`. */
  function endRun(repo: Repo, status: string): void {
    const run = repo.runs.findLast((entry) => entry.status === 'waiting');
    if (run === undefined) throw new Error('fake forgejo: no job waits');
    run.status = status;
    const at = { created_at: new Date().toISOString(), run_number: run.number };
    repo.jobs.unshift({ ...at, ...JOB, head_sha: run.sha, status });
    say(repo, run, status);
  }

  function page<T>(
    all: readonly T[],
    query: URLSearchParams,
    shown: (entry: T) => unknown,
  ): Response {
    const { entries, headers } = cut(all, query);
    return Response.json(entries.map(shown), { headers });
  }

  function cut<T>(
    all: readonly T[],
    query: URLSearchParams,
  ): { entries: readonly T[]; headers: Record<string, string> } {
    const size = Math.min(Number(query.get('limit') ?? 30), pageCap);
    const from = (Number(query.get('page') ?? 1) - 1) * size;
    return {
      entries: all.slice(from, from + size),
      headers: { 'x-total-count': String(all.length) },
    };
  }

  return {
    url,
    requests,
    stop: async () => server.stop(true),
    addPull: (name, pull) => {
      const repo = repos.get(name);
      if (repo === undefined) throw new Error(`fake forgejo: no repo ${name}`);
      newPull(repo, pull);
    },
    endRun: (name, status) => {
      const repo = repos.get(name);
      if (repo !== undefined) endRun(repo, status);
    },
    setAuthor: (name, number, foreign) => {
      const pull = repos.get(name)?.pulls[number - 1];
      if (pull !== undefined) pull.author = foreign ? OTHER : ME;
    },
    gitWith: () => {
      const git = Bun.which('git') ?? 'git';
      const here = `-c "url.${root}/.insteadOf=${url}/"`;
      const who = `export ${PUSHER}="\${GIT_CONFIG_VALUE_0##* }"`;
      // `git remote get-url` must still name the server.
      return `[ "$1" = remote ] && exec "${git}" "$@"\n${who}\nexec "${git}" ${here} "$@"`;
    },
  };
}

function statusShown({ address, created, ...status }: Status): unknown {
  return { ...status, target_url: address, created_at: created };
}

/** A push in the repo's activity. */
function pushShown({ sha, ref, login }: PushedCommit): unknown {
  const user = login === OTHER.login ? OTHER : ME;
  return {
    op_type: 'commit_repo',
    act_user_id: user.id,
    act_user: user,
    ref_name: ref,
    content: JSON.stringify({ HeadCommit: { Sha1: sha } }),
  };
}

/** Squash-merges as Forgejo does: what is required first, then the head, then the branch. */
function merge({ repo, branches, body }: Call, pull: Pull): Response {
  if (pull.state === 'closed') return failed(405, '');
  if (isDraft(pull)) return failed(405, 'work in progress');
  const base = branches.get(pull.base);
  const tree = treeOf(pull, repo, branches);
  if (base === undefined || tree === undefined)
    return failed(405, 'Please try again later');
  const statuses = latest(repo, pull.sha);
  const required = repo.required.get(pull.base) ?? [];
  const passed = required.every((pattern) => {
    const found = statuses.filter(({ context }) =>
      pattern.endsWith('*')
        ? context.startsWith(pattern.slice(0, -1))
        : context === pattern,
    );
    return (
      found.length > 0 && found.every(({ status }) => status === 'success')
    );
  });
  if (!passed)
    return failed(
      405,
      'not allowed to merge [reason: Not all required status checks successful]',
    );
  if (body.head_commit_id !== pull.sha)
    return failed(409, `head out of date [expected_head: ${pull.sha}]`);
  const title = `${pull.title} (#${pull.number})`;
  pull.squash = repo.git.squash(pull.base, base, tree, title);
  pull.state = 'closed';
  if (body.delete_branch_after_merge === true) {
    for (const other of repo.pulls)
      if (other.state === 'open' && other.base === pull.head)
        other.base = pull.base;
    repo.git.deleteBranch(pull.head);
  }
  return empty(200);
}

/** The newest status of every context of `sha`. */
function latest(repo: Repo, sha: string): readonly Status[] {
  const seen = new Set<string>();
  return repo.statuses.filter((status) => {
    if (status.sha !== sha || seen.has(status.context)) return false;
    seen.add(status.context);
    return true;
  });
}

function newPull(
  repo: Repo,
  pull: Pick<Pull, 'head' | 'base'> & Partial<Pull>,
): Pull {
  const made: Pull = {
    state: 'open',
    title: 'x',
    body: '',
    sha: '0'.repeat(40),
    author: ME,
    scheduler: undefined,
    ...pull,
    number: repo.pulls.length + 1,
  };
  repo.pulls.push(made);
  return made;
}

/** An open PR's head is its branch's commit, and `refs/pull/<n>/head` names it; whether it moved. */
function follow(
  repo: Repo,
  pull: Pull,
  branches: ReadonlyMap<string, string>,
): boolean {
  const sha = branches.get(pull.head);
  if (pull.state === 'closed' || sha === undefined || sha === pull.sha)
    return false;
  if (pull.fork === true) return false;
  pull.sha = sha;
  repo.git.showPull(pull.number, sha);
  return true;
}

function settings(name: string, repo: Repo): unknown {
  return {
    full_name: name,
    owner: repo.owner,
    private: repo.isPrivate,
    default_branch: 'main',
    default_delete_branch_after_merge: repo.deletesBranch,
    has_actions: true,
  };
}

function shape(
  pull: Pull,
  repo: Repo,
  branches: ReadonlyMap<string, string>,
  address: string,
): unknown {
  const { number, state, title, body, head, base, sha, squash, author } = pull;
  return {
    id: number,
    number,
    state,
    title,
    body,
    user: author,
    flow: 0,
    draft: isDraft(pull),
    mergeable:
      state === 'open' &&
      !isDraft(pull) &&
      treeOf(pull, repo, branches) !== undefined,
    merged: squash !== undefined,
    merge_commit_sha: squash ?? NOTHING,
    html_url: `${address}/pulls/${number}`,
    base: { label: base, ref: base, repo_id: repo.id },
    head: {
      label: head,
      ref: branches.has(head) ? head : `refs/pull/${number}/head`,
      sha,
      repo_id: pull.fork === true ? 99 : repo.id,
    },
  };
}

function treeOf(
  pull: Pull,
  repo: Repo,
  branches: ReadonlyMap<string, string>,
): string | undefined {
  const base = branches.get(pull.base);
  return base === undefined ? undefined : repo.git.mergedTree(base, pull.sha);
}

function isDraft(pull: Pull): boolean {
  return /^(?:WIP:|\[WIP\])/i.test(pull.title);
}

function empty(status: number): Response {
  return new Response(undefined, { status });
}

function failed(status: number, message: string): Response {
  return Response.json({ message, url: '/api/swagger' }, { status });
}

export interface FakeForgejo {
  readonly url: string;
  /** Every request as `<method> <path below the API>`. */
  readonly requests: readonly string[];
  readonly stop: () => Promise<void>;
  /** A PR as the API would not make it: from a fork, closed, or of a branch that is not there. */
  readonly addPull: (
    repo: string,
    pull: Pick<Pull, 'head' | 'base'> &
      Partial<Pick<Pull, 'title' | 'state' | 'fork'>>,
  ) => void;
  /** Ends the run that waits longest, in a repo with a workflow. */
  readonly endRun: (repo: string, status: string) => void;
  /** Says that someone outside the organisation opened a PR, or the user did. */
  readonly setAuthor: (repo: string, number: number, foreign: boolean) => void;
  /** The body of a shell script `git` that fetches from and pushes to these repos. */
  readonly gitWith: () => string;
}

interface Call {
  readonly method: string;
  readonly name: string;
  readonly repo: Repo;
  readonly branches: ReadonlyMap<string, string>;
  /** The path below the repo. */
  readonly rest: string;
  readonly query: URLSearchParams;
  readonly body: Record<string, unknown>;
  /** Who asks. */
  readonly user: Account;
}

interface Repo {
  readonly id: number;
  readonly owner: Account;
  readonly git: BareRepo;
  isPrivate: boolean;
  deletesBranch: boolean;
  readonly pulls: Pull[];
  /** The newest first. */
  readonly statuses: Status[];
  /** The jobs a runner took, the newest first. */
  readonly jobs: unknown[];
  /** The runs of the workflow, the newest first. */
  readonly runs: Run[];
  hasWorkflow: boolean;
  /** The checks that the protection of a branch requires. */
  readonly required: Map<string, readonly string[]>;
  /** The logins that may merge; everyone when empty. */
  mergers: readonly string[];
}

interface Pull {
  readonly number: number;
  state: 'open' | 'closed';
  readonly head: string;
  base: string;
  title: string;
  body: string;
  /** The last commit of its branch. */
  sha: string;
  author: Account;
  /** Whose merge of it waits for its checks. */
  scheduler: string | undefined;
  readonly fork?: boolean;
  /** The commit of a merged PR. */
  squash?: string;
}

interface Run {
  readonly number: number;
  readonly pull: number;
  readonly sha: string;
  status: string;
  /** What else the API says of it. */
  shown?: object;
}

interface Status {
  readonly id: number;
  readonly sha: string;
  readonly context: string;
  readonly status: string;
  readonly address: string;
  readonly created: string;
  /** Who posted it; nothing for Actions. */
  readonly creator: unknown;
}

type PushedCommit = ReturnType<BareRepo['pushes']>[number];

interface Account {
  readonly id: number;
  readonly login: string;
}
