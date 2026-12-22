/**
 * How the client judges what a real server cannot be made to answer at will:
 * the words of a status, an answer that cannot be read, a merge whose answer
 * says no or does not come. The rest is in `forgejo-stack.test.ts`.
 */
import { describe, expect, test } from 'bun:test';
import { loginHint } from '../stack/push.ts';
import { forgejoHost } from './forgejo.ts';

const HEAD = 'ab'.repeat(20);
const PULL = {
  id: 1,
  number: 1,
  state: 'open',
  title: 'feat: a',
  body: '',
  draft: false,
  merged: false,
  mergeable: true,
  html_url: 'x',
  user: { id: 1, login: 'octo' },
  base: { label: 'main', repo_id: 5 },
  head: { label: 'feat/a', sha: HEAD, repo_id: 5 },
};
const REPO = {
  default_branch: 'main',
  owner: { id: 1, login: 'octo' },
  private: true,
};
const OPEN_BRANCH = { enable_status_check: false };

/** What a server answers per path; a function is asked at each request. */
async function withServer<T>(
  answers: Answers,
  run: (host: ReturnType<typeof forgejoHost>) => Promise<T>,
): Promise<T> {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async ({ method, url }) => {
      const path = new URL(url).pathname.replace('/api/v1/repos/octo/app', '');
      const known = answers[`${method} ${path}`] ?? answers[path];
      const answer = isAsked(known) ? await known() : known;
      if (answer instanceof Response) return answer;
      return Response.json(answer ?? {}, {
        status: known === undefined ? 404 : 200,
      });
    },
  });
  try {
    return await run(
      forgejoHost({
        cwd: '/',
        env: { FORGEJO_TOKEN: 'fa'.repeat(20) },
        api: `http://127.0.0.1:${server.port ?? 0}/api/v1`,
        repo: 'octo/app',
        sleep: async () => Promise.resolve(),
      }),
    );
  } finally {
    await server.stop(true);
  }
}

function isAsked(answer: unknown): answer is () => unknown {
  return typeof answer === 'function';
}

function combined(...states: unknown[]): Response {
  const statuses = states.map((status, id) =>
    typeof status === 'string' ? { id, context: `job ${id}`, status } : status,
  );
  return Response.json(
    { total_count: statuses.length, statuses },
    { headers: { 'x-total-count': String(statuses.length) } },
  );
}

/** The merge state and checks of PR 1, or the error. */
async function judged(answers: Answers): Promise<string> {
  const all = {
    '/pulls/1': PULL,
    '/branches/main': OPEN_BRANCH,
    ...answers,
  };
  return withServer(all, async (host) => {
    try {
      const pr = await host.pullRequest(1, [
        'checks',
        'mergeable',
        'mergeStateStatus',
      ]);
      return `${pr?.mergeStateStatus ?? ''} ${pr?.mergeable ?? ''} ${pr?.checks ?? ''}`;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
}

describe('the checks of a head on Forgejo', () => {
  const STATUS = `/commits/${HEAD}/status`;
  const of = async (...states: unknown[]): Promise<string> =>
    judged({ [STATUS]: () => combined(...states) });

  test('only successes are green; an unknown word is red, none at all is not finished', async () => {
    expect(await of('success', 'success')).toBe('CLEAN MERGEABLE success');
    expect(await of('success', 'pending')).toBe('BLOCKED MERGEABLE pending');
    for (const word of ['failure', 'error', 'warning', 'skipped', ''])
      expect(await of('success', word)).toBe('BLOCKED MERGEABLE failure');
    expect(await judged({ [STATUS]: { total_count: 0 } })).toBe(
      'BLOCKED MERGEABLE pending',
    );
  });

  test('every page counts', async () => {
    let page = 0;
    const paged = (): Response => {
      page += 1;
      const status = page === 3 ? 'failure' : 'success';
      const statuses = [{ id: page, context: `job ${page}`, status }];
      return Response.json(
        { total_count: 1, statuses },
        { headers: { 'x-total-count': '3' } },
      );
    };
    expect(await judged({ [STATUS]: paged })).toBe('BLOCKED MERGEABLE failure');
  });

  test('what cannot be read is an error', async () => {
    const path = `GET repos/octo/app${STATUS}: returned`;
    expect(await of('success', undefined)).toBe(
      `${path} an entry without content`,
    );
    expect(await of('success', { id: 7, context: 'x' })).toBe(
      `${path} an invalid status`,
    );
    for (const body of [{ total_count: 1 }, [], 'x'])
      expect(await judged({ [STATUS]: body })).toBe(`${path} an invalid list`);
    expect(await judged({})).toStartWith(`GET repos/octo/app${STATUS}: 404`);
  });

  test('a required name is a pattern; one that cannot be read stops', async () => {
    const need = async (...names: unknown[]): Promise<string> =>
      judged({
        [STATUS]: () => combined('success', 'success'),
        '/branches/main': {
          enable_status_check: true,
          status_check_contexts: names,
        },
      });
    expect(await need('job 0', 'job ?', '*')).toBe('CLEAN MERGEABLE success');
    expect(await need('job')).toBe('BLOCKED MERGEABLE pending');
    expect(await need('job.0')).toBe('BLOCKED MERGEABLE pending');
    for (const name of ['job {0,1}', 'job [0]', 3])
      expect(await need(name)).toContain('cannot be read');
    expect(
      await judged({
        [STATUS]: () => combined('success'),
        '/branches/main': {},
      }),
    ).toEndWith('returned an invalid branch');
  });

  test('a PR that does not merge yet is asked again, then conflicts', async () => {
    let asked = 0;
    const slow = (): unknown => {
      asked += 1;
      return { ...PULL, mergeable: asked > 3 };
    };
    const green = { [STATUS]: () => combined('success') };
    expect(await judged({ ...green, '/pulls/1': slow })).toBe(
      'CLEAN MERGEABLE success',
    );
    const never = { ...PULL, mergeable: false };
    expect(await judged({ ...green, '/pulls/1': never })).toBe(
      'DIRTY CONFLICTING failure',
    );
  });

  test('a PR without a branch (AGit) counts as one from a fork', async () => {
    const pushed = { ...PULL, flow: 1 };
    const isFork = await withServer({ '/pulls/1': pushed }, async (host) =>
      host.pullRequest(1, ['isCrossRepository']),
    );
    expect(isFork?.isCrossRepository).toBe(true);
  });
});

describe('a merge on Forgejo', () => {
  const merge = async (
    answer: () => unknown,
    now: Record<string, unknown>,
    timeoutMs = 5000,
  ): Promise<string> =>
    withServer(
      { '': REPO, '/pulls/1': now, 'POST /pulls/1/merge': answer },
      async (host) => {
        try {
          return await host.mergePullRequest(1, HEAD, timeoutMs);
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
    );
  const refused = (): Response =>
    Response.json({ message: 'no right to delete' }, { status: 403 });
  const merged = { ...PULL, state: 'closed', merged: true };

  test('refused after the merge itself is a merge, of this head only', async () => {
    expect(await merge(refused, merged)).toBe('accepted');
    const message = 'POST repos/octo/app/pulls/1/merge: 403 no right to delete';
    expect(await merge(refused, PULL)).toBe(message);
    const other = { ...merged, head: { ...PULL.head, sha: 'cd'.repeat(20) } };
    expect(await merge(refused, other)).toBe(message);
  });

  test('without an answer in time is left open', async () => {
    const late = async (): Promise<unknown> => {
      await Bun.sleep(300);
      return {};
    };
    expect(await merge(late, PULL, 50)).toBe('timed out');
  });
});

test('git without a login on Forgejo gets a hint, on GitHub and for another failure none', () => {
  const asked = "fatal: could not read Username for 'https://code.example.org'";
  expect(loginHint('Forgejo', asked)).toContain('credential helper');
  expect(
    loginHint(
      'Forgejo',
      'git@code.example.org: Permission denied (publickey).',
    ),
  ).toContain('SSH address');
  expect(loginHint('Forgejo', '! [rejected] (non-fast-forward)')).toBe('');
  expect(loginHint('GitHub', asked)).toBe('');
});

type Answers = Readonly<Record<string, unknown>>;
