/**
 * How the client judges what a real server cannot be made to answer at will:
 * the words of a status, an answer that cannot be read, a merge whose answer
 * says no or does not come. The rest is in `forgejo-stack.test.ts`.
 */
import { describe, expect, test } from 'bun:test';
import { loginHint } from '../stack/push.ts';
import { forgejoHost } from './forgejo.ts';

const HEAD = 'ab'.repeat(20);
const OWNER = { id: 1, login: 'octo' };
const BOT = { id: 9, login: 'bot' };
const MALLORY = { id: 77, login: 'mallory' };
/** JSON's word for nothing, which this code base does not write. */
const NOTHING: unknown = JSON.parse('null');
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
  user: OWNER,
  base: { label: 'main', repo_id: 5 },
  head: { label: 'feat/a', sha: HEAD, repo_id: 5 },
};
const REPO = {
  default_branch: 'main',
  owner: OWNER,
  private: true,
};
const OPEN_BRANCH = { enable_status_check: false };

/** What a server answers per path; a function is asked at each request. */
async function withServer<T>(
  answers: Answers,
  run: (host: ReturnType<typeof forgejoHost>) => Promise<T>,
  trustedAccounts?: readonly number[],
): Promise<T> {
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async ({ method, url }) => {
      const path = new URL(url).pathname
        .replace('/api/v1/repos/octo/app', '')
        .replace('/api/v1', '');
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
        trustedAccounts,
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

/** A status by the owner, unless `more` names someone else. */
function status(id: number, word: string, more: object = {}): object {
  return {
    id,
    context: `job ${id}`,
    status: word,
    creator: OWNER,
    created_at: '2026-01-02T00:00:00Z',
    ...more,
  };
}

function statuses(...states: unknown[]): Response {
  return list(
    states.map((word, id) =>
      typeof word === 'string' ? status(id, word) : word,
    ),
  );
}

/** `first` as the first page of a list without a total, then empty ones. */
function pages(first: object): () => unknown {
  let asked = 0;
  return () => {
    asked += 1;
    return asked === 1 ? first : { workflow_runs: [] };
  };
}

function list(entries: readonly unknown[]): Response {
  return Response.json(entries, {
    headers: { 'x-total-count': String(entries.length) },
  });
}

/** The merge state and checks of PR 1, or the error. */
async function judged(
  answers: Answers,
  trustedAccounts?: readonly number[],
): Promise<string> {
  const all = {
    '': { ...REPO, has_actions: '/actions/runs' in answers },
    '/orgs/octo': {},
    '/orgs/octo/members': () => list([OWNER, BOT]),
    '/pulls/1': PULL,
    '/branches/main': OPEN_BRANCH,
    ...answers,
  };
  return withServer(
    all,
    async (host) => {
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
    },
    trustedAccounts,
  );
}

describe('the checks of a head on Forgejo', () => {
  const STATUS = `/commits/${HEAD}/statuses`;
  const of = async (...states: unknown[]): Promise<string> =>
    judged({ [STATUS]: () => statuses(...states) });

  test('only successes are green; an unknown word is red, none at all is not finished', async () => {
    expect(await of('success', 'success')).toBe('CLEAN MERGEABLE success');
    expect(await of('success', 'pending')).toBe('BLOCKED MERGEABLE pending');
    for (const word of ['failure', 'error', 'warning', 'skipped', ''])
      expect(await of('success', word)).toBe('BLOCKED MERGEABLE failure');
    expect(await of()).toBe('BLOCKED MERGEABLE pending');
  });

  test('every page counts', async () => {
    let page = 0;
    const paged = (): Response => {
      page += 1;
      const word = page === 3 ? 'failure' : 'success';
      return Response.json([status(page, word)], {
        headers: { 'x-total-count': '3' },
      });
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
    expect(await of(status(7, 'success', { creator: {} }))).toBe(
      `${path} an invalid user`,
    );
    for (const body of [{ total_count: 1 }, 'x'])
      expect(await judged({ [STATUS]: body })).toBe(`${path} an invalid list`);
    expect(await judged({})).toStartWith(`GET repos/octo/app${STATUS}: 404`);
  });

  test('a required name is a pattern; one that cannot be read stops', async () => {
    const need = async (...names: unknown[]): Promise<string> =>
      judged({
        [STATUS]: () => statuses('success', 'success'),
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
        [STATUS]: () => statuses('success'),
        '/branches/main': {},
      }),
    ).toEndWith('returned an invalid branch');
  });

  const GREEN = 'CLEAN MERGEABLE success';
  const PENDING = 'BLOCKED MERGEABLE pending';
  const RED = 'BLOCKED MERGEABLE failure';

  test('of several posters of a name each has a say, by its newest status; a stranger only against', async () => {
    const say = (id: number, word: string, creator: object): object =>
      status(id, word, { context: 'check', creator });
    const other = status(9, 'success');
    expect(await of(say(1, 'failure', OWNER), say(2, 'success', OWNER))).toBe(
      GREEN,
    );
    expect(await of(say(1, 'failure', OWNER), say(2, 'success', BOT))).toBe(
      RED,
    );
    expect(
      await of(other, say(1, 'pending', BOT), say(2, 'success', OWNER)),
    ).toBe(PENDING);
    expect(await of(other, say(1, 'success', MALLORY))).toBe(GREEN);
    expect(await of(other, say(1, 'failure', MALLORY))).toBe(RED);
    expect(await of(say(1, 'success', MALLORY))).toContain(
      'the success of "check" does not count: mallory (user ID 77) posted it, who is no member',
    );
    // A bot counts once it is listed, as an author does.
    const byBot = { [STATUS]: () => statuses(say(1, 'success', BOT)) };
    expect(await judged(byBot, [BOT.id])).toBe(GREEN);
    expect(await judged(byBot, [OWNER.id])).toContain(
      'bot (user ID 9) posted it, who is not in trustedAccounts',
    );
  });

  describe('of Forgejo Actions', () => {
    /** One without a poster, as Actions post them, and accounts that are gone. */
    const job = (id: number, word: string, more: object = {}): object =>
      status(id, word, {
        context: 'ci / check (push)',
        creator: NOTHING,
        target_url: '/octo/app/actions/runs/4/jobs/0',
        ...more,
      });
    const at = (number: number): object => ({
      target_url: `/octo/app/actions/runs/${number}/jobs/0`,
    });
    const ran = (word: string, more: object = {}): object => ({
      name: 'check',
      event: 'push',
      run_number: 4,
      head_sha: HEAD,
      status: word,
      created_at: '2026-01-02T00:00:01Z',
      ...more,
    });
    /** Older than the first status, where reading stops. */
    const OLD_JOB = ran('success', {
      created_at: '2026-01-01T00:00:00Z',
      head_sha: 'ef'.repeat(20),
    });
    const push = (word: string, more: object = {}, ref = 'feat/a'): object => ({
      index_in_repo: 4,
      workflow_id: 'ci.yml',
      trigger_event: 'push',
      event_payload: JSON.stringify({ ref: `refs/heads/${ref}` }),
      trigger_user: OWNER,
      commit_sha: HEAD,
      status: word,
      ...more,
    });
    const pulled = (
      number: number,
      word: string,
      more: object = {},
      base = 'main',
    ): object =>
      push(word, {
        index_in_repo: number,
        trigger_event: 'pull_request',
        event_payload: JSON.stringify({
          number: 1,
          pull_request: { base: { ref: base } },
        }),
        ...more,
      });
    const other = status(9, 'success');
    const ofRuns = async (
      runs: readonly object[],
      jobs: readonly object[],
      ...states: object[]
    ): Promise<string> =>
      judged({
        [STATUS]: () => statuses(...states),
        '/actions/runs': pages({ workflow_runs: runs }),
        '/actions/tasks': { workflow_runs: [...jobs, OLD_JOB] },
      });
    const ofJobs = async (
      jobs: readonly object[],
      ...states: object[]
    ): Promise<string> => ofRuns([push('success')], jobs, ...states);

    test('a success needs a job of that name, run and commit that ended so', async () => {
      expect(await ofJobs([ran('success')], job(1, 'success'))).toBe(GREEN);
      expect(await ofJobs([ran('skipped')], job(1, 'success'))).toBe(GREEN);
      for (const jobs of [
        [],
        [ran('failure')],
        [ran('running'), ran('success')],
        [ran('success', { name: 'lint' })],
        [ran('success', { run_number: 5 })],
        [ran('success', { head_sha: 'cd'.repeat(20) })],
        [ran('success', { event: 'pull_request' })],
      ])
        expect(await ofJobs(jobs, job(1, 'success'))).toContain(
          'the success of "ci / check (push)" does not count: no job of Forgejo Actions shows it',
        );
      expect(
        await ofJobs([ran('success')], job(1, 'success', { target_url: '' })),
      ).toContain('does not count: no run of Forgejo Actions shows it');
      const longer = [ran('success'), ran('failure', { name: 'a / check' })];
      const context = { context: 'ci / a / check (push)' };
      expect(await ofJobs(longer, other, job(1, 'success', context))).toBe(
        GREEN,
      );
      expect(await ofJobs(longer, job(1, 'success', context))).toContain(
        'does not count',
      );
    });

    test('a run speaks for itself, whatever is posted over its statuses', async () => {
      const states = [other, job(1, 'failure'), job(2, 'success')] as const;
      const jobs = [ran('success')];
      expect(await ofRuns([push('failure')], jobs, ...states)).toBe(RED);
      expect(await ofRuns([push('cancelled')], jobs, ...states)).toBe(RED);
      // Its job runs again: the old one is green, or red, until then.
      for (const word of ['waiting', 'blocked', 'running'])
        expect(await ofRuns([push(word)], jobs, ...states)).toBe(PENDING);
      expect(await ofRuns([push('success')], jobs, ...states)).toBe(GREEN);
      // A run without a status yet.
      expect(await ofRuns([push('waiting')], [], other)).toBe(PENDING);
      // One that is not listed: only against the merge.
      expect(await ofRuns([], [], other, job(1, 'failure'))).toBe(RED);
    });

    test('a job skipped with the one it needs never ran, and holds nothing up', async () => {
      const waits = job(1, 'pending');
      expect(await ofJobs([], other, waits, job(2, 'success'))).toBe(GREEN);
    });

    test('only a run for this pull request counts, by someone whose work may land', async () => {
      const jobs = [ran('success')];
      for (const run of [
        push('success', {}, 'copy'),
        push('success', { trigger_user: MALLORY }),
        push('success', { trigger_event: 'workflow_dispatch' }),
        push('success', { event_payload: '' }),
        pulled(4, 'success', { event_payload: '{"number":2}' }),
        pulled(4, 'success', { trigger_event: 'pull_request_target' }, 'own'),
      ])
        expect(await ofRuns([run], jobs, job(1, 'success'))).toContain(
          'does not count: run 4 of Forgejo Actions is not the newest one for this pull request',
        );
      for (const run of [
        pulled(4, 'success', {}, 'feat/below'),
        pulled(4, 'success', { trigger_event: 'pull_request_target' }),
      ])
        expect(await ofRuns([run], jobs, job(1, 'success'))).toBe(GREEN);
      // Nor does a foreign run count against it.
      const foreign = push('failure', { index_in_repo: 5 }, 'copy');
      const runs = [foreign, push('success')];
      expect(
        await ofRuns(runs, jobs, job(1, 'success'), job(2, 'failure', at(5))),
      ).toBe(GREEN);
    });

    test('of one workflow file the newest run counts, of several the worst', async () => {
      const event = 'pull_request';
      const context = { context: 'ci / check (pull_request)' };
      const jobs = [4, 5].map((run) =>
        ran('success', { run_number: run, event }),
      );
      const states = [4, 5].map((run) =>
        job(run, 'success', { ...context, ...at(run) }),
      );
      const both = async (...runs: object[]): Promise<string> =>
        ofRuns(runs, jobs, ...states);
      const twin = { workflow_id: 'twin.yml' };
      expect(await both(pulled(4, 'failure'), pulled(5, 'success'))).toBe(
        GREEN,
      );
      expect(await both(pulled(5, 'failure'), pulled(4, 'success'))).toBe(RED);
      expect(await both(pulled(5, 'success', twin), pulled(4, 'failure'))).toBe(
        RED,
      );
      expect(await both(pulled(5, 'success', twin), pulled(4, 'success'))).toBe(
        GREEN,
      );
    });

    test('its jobs are asked for only once they decide, nothing where Actions are off', async () => {
      const runs = (): Answers => ({
        '/actions/runs': pages({ workflow_runs: [push('success')] }),
      });
      const waits = { ...runs(), [STATUS]: () => statuses(job(1, 'pending')) };
      expect(await judged(waits)).toBe(PENDING);
      const green = { ...runs(), [STATUS]: () => statuses(job(1, 'success')) };
      expect(await judged(green)).toStartWith(
        'GET repos/octo/app/actions/tasks: 404',
      );
      expect(await of('success')).toBe(GREEN);
      const on = { '': { ...REPO, has_actions: true } };
      expect(
        await judged({ ...on, [STATUS]: () => statuses('success') }),
      ).toStartWith('GET repos/octo/app/actions/runs: 404');
    });
  });

  test('a PR that does not merge yet is asked again, then conflicts', async () => {
    let asked = 0;
    const slow = (): unknown => {
      asked += 1;
      return { ...PULL, mergeable: asked > 3 };
    };
    const green = { [STATUS]: () => statuses('success') };
    expect(await judged({ ...green, '/pulls/1': slow })).toBe(
      'CLEAN MERGEABLE success',
    );
    const never = { ...PULL, mergeable: false };
    expect(await judged({ ...green, '/pulls/1': never })).toBe(
      'DIRTY CONFLICTING failure',
    );
  });

  test('a scheduled merge is found behind pages the server left empty', async () => {
    const entry = { id: 7, type: 'pull_scheduled_merge', user: MALLORY };
    const said = [[{ id: 1, type: 'comment' }], NOTHING, NOTHING, [entry]];
    let asked = 0;
    const timeline = (): Response => {
      const page = said[asked] ?? NOTHING;
      asked += 1;
      const total = Array.isArray(page) ? page.length : 0;
      return Response.json(page, {
        headers: { 'x-total-count': String(total) },
      });
    };
    const by = await withServer(
      { '/issues/1/timeline': timeline },
      async (host) => host.scheduledBy(1),
    );
    expect(by).toEqual(MALLORY);
    expect(asked).toBe(7);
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
