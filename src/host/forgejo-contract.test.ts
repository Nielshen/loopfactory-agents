/**
 * What the Forgejo client relies on, once against the fake and, when
 * `LOOPFACTORY_FORGEJO_TEST_URL` and `LOOPFACTORY_FORGEJO_TEST_TOKEN` name a
 * server to try it on, against that one too: then the fake cannot drift. The
 * token needs `write:repository` and `write:user`; the run makes one repo of
 * its own under the token's user and deletes it.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkPrBody } from '../check/pr-body.ts';
import { prTitle } from '../check/pr-title.ts';
import { exec, isRecord } from '../check/shared.ts';
import { handoff } from '../handoff.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { DESCRIPTION, HostError } from './code-host.ts';
import type { DescriptionHost } from './code-host.ts';
import { fakeForgejo } from './fake-forgejo.ts';
import { codeHost } from './resolve.ts';

const SLOW = 60_000;
const FAKE_TOKEN = 'fa'.repeat(20);
const { LOOPFACTORY_FORGEJO_TEST_URL, LOOPFACTORY_FORGEJO_TEST_TOKEN } =
  process.env;
const BODY =
  '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: ready.\nFriction: none\n<!-- handoff:end -->\n';
const RULES = { headings: ['Summary'], handoff: true };

const servers: [string, () => Server][] = [
  [
    'the fake',
    () => {
      const fake = fakeForgejo(FAKE_TOKEN);
      return { url: fake.url, token: FAKE_TOKEN, stop: fake.stop };
    },
  ],
];
if (
  LOOPFACTORY_FORGEJO_TEST_URL !== undefined &&
  LOOPFACTORY_FORGEJO_TEST_TOKEN !== undefined
)
  servers.push([
    'a real server',
    () => ({
      url: LOOPFACTORY_FORGEJO_TEST_URL,
      token: LOOPFACTORY_FORGEJO_TEST_TOKEN,
      stop: async () => Promise.resolve(),
    }),
  ]);

describe.each(servers)('Forgejo, %s', (_name, start) => {
  const server = start();
  const { url, token } = server;
  const env = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    FORGEJO_URL: url,
    FORGEJO_TOKEN: token,
  };
  const name = `lf-contract-${Date.now().toString(36)}`;
  /** Everything a verb printed or an error said. */
  const said: string[] = [];
  const io = {
    log: (line: string) => said.push(line),
    error: (line: string) => said.push(line),
  };
  let repo = '';
  let cwd = '';
  let host: DescriptionHost;
  let squash = '';

  async function api(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> {
    const response = await fetch(`${url}/api/v1/${path}`, {
      method,
      headers: {
        authorization: `token ${token}`,
        'content-type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(`${method} ${path}: ${response.status} ${text}`);
    const parsed: unknown = text === '' ? {} : JSON.parse(text);
    return isRecord(parsed) ? parsed : {};
  }

  /** A branch with one commit, and its PR. */
  async function pull(head: string, base: string): Promise<string> {
    const file = `${head.replace('/', '-')}.ts`;
    const made = await api('POST', `repos/${repo}/contents/${file}`, {
      content: btoa(file),
      message: `feat: ${head}`,
      branch: base,
      new_branch: head,
    });
    await api('POST', `repos/${repo}/pulls`, {
      head,
      base,
      title: `feat: ${head}`,
      body: BODY,
    });
    const { commit } = made;
    return isRecord(commit) ? String(commit.sha) : '';
  }

  /** The error of a call that must fail, kept for the search for the token. */
  async function refusal(run: Promise<unknown>): Promise<string> {
    try {
      await run;
    } catch (error) {
      if (!(error instanceof HostError)) throw error;
      said.push(error.message);
      return error.message;
    }
    throw new Error('the call was answered');
  }

  beforeAll(async () => {
    const { login } = await api('GET', 'user');
    repo = `${String(login)}/${name}`;
    const settings = { name, auto_init: true, default_branch: 'main' };
    await api('POST', 'user/repos', settings);
    // 1 is merged and its branch deleted; 3 is stacked on 2.
    const head = await pull('feat/done', 'main');
    for (let tries = 0; ; tries += 1) {
      try {
        const merge = { Do: 'squash', head_commit_id: head };
        await api('POST', `repos/${repo}/pulls/1/merge`, merge);
        break;
      } catch (error) {
        // A real server first works out whether the PR can be merged.
        if (tries === 20) throw error;
        await Bun.sleep(500);
      }
    }
    squash = String(
      (await api('GET', `repos/${repo}/pulls/1`)).merge_commit_sha,
    );
    await api('DELETE', `repos/${repo}/branches/feat%2Fdone`);
    await pull('feat/a', 'main');
    await pull('feat/b', 'feat/a');
    cwd = await testTempDir('forgejo-contract-');
    for (const args of [
      ['init', '-q', '-b', 'feat/a'],
      ['remote', 'add', 'origin', `${url}/${repo}.git`],
    ])
      expect((await exec(['git', ...args], { cwd })).code).toBe(0);
    host = codeHost({ cwd, env });
  }, SLOW);

  afterAll(async () => {
    await api('DELETE', `repos/${repo}-moved`);
    await server.stop();
  });

  test('a PR by number, by branch and of the checkout', async () => {
    const wanted = {
      number: 2,
      url: `${url}/${repo}/pulls/2`,
      state: 'OPEN',
      title: 'feat: feat/a',
      body: BODY,
      baseRefName: 'main',
      headRefName: 'feat/a',
    };
    expect(await host.pullRequest(2, DESCRIPTION)).toEqual(wanted);
    expect(await host.pullRequest('feat/a', DESCRIPTION)).toEqual(wanted);
    expect(await host.pullRequest(undefined, DESCRIPTION)).toEqual(wanted);
    expect(await prTitle({ env, root: cwd })).toBe('feat: feat/a');
  });

  test('a merged PR keeps the name of its deleted branch', async () => {
    expect(await host.pullRequest('feat/done', DESCRIPTION)).toMatchObject({
      number: 1,
      state: 'MERGED',
      headRefName: 'feat/done',
    });
  });

  test('none is undefined, a repo the token cannot see is an error', async () => {
    expect(await host.pullRequest(99, DESCRIPTION)).toBeUndefined();
    expect(await host.pullRequest('feat/none', DESCRIPTION)).toBeUndefined();
    const other = codeHost({ cwd, env, repo: `${repo}-none` });
    const gone = `GET repos/${repo}-none: 404 The target couldn't be found.`;
    expect(await refusal(other.pullRequest(1, DESCRIPTION))).toBe(gone);
    expect(await refusal(other.pullRequestsForCommit(squash))).toStartWith(
      `GET repos/${repo}-none/commits/${squash}/pull: 404`,
    );
  });

  test('the PRs stacked on a branch, and the PR of a commit', async () => {
    const onto = async (branch: string): Promise<number[]> =>
      (await host.pullRequestsOnto(branch, DESCRIPTION)).map((pr) => pr.number);
    expect(await onto('feat/a')).toEqual([3]);
    expect(await onto('feat/b')).toEqual([]);
    expect(await host.pullRequestsForCommit(squash)).toEqual([1]);
    expect(await host.pullRequestsForCommit('0'.repeat(40))).toEqual([]);
  });

  test('a list has the newest first', async () => {
    const response = await fetch(
      `${url}/api/v1/repos/${repo}/pulls?state=all`,
      {
        headers: { authorization: `token ${token}` },
      },
    );
    const entries: unknown = await response.json();
    const numbers = Array.isArray(entries)
      ? entries.map((entry: unknown) => (isRecord(entry) ? entry.number : 0))
      : [];
    expect(numbers).toEqual([3, 2, 1]);
  });

  test('a body comes back as it was written', async () => {
    const body = 'Größe `$HOME` "x"\r\n\n<!-- a --> 🤖\n';
    await host.editPullRequest(3, { body });
    expect((await host.pullRequest('feat/b', DESCRIPTION))?.body).toBe(body);
    await host.editPullRequest(3, { body: BODY });
    expect(await refusal(host.editPullRequest(99, { body }))).toBe(
      `PATCH repos/${repo}/pulls/99: 404 The target couldn't be found.`,
    );
  });

  test('handoff reads, checks, writes and links the stack', async () => {
    const run = async (...args: string[]): Promise<string> => {
      const before = said.length;
      const code = await handoff(args, io, cwd, env);
      return `${code} ${said.slice(before).join('\n')}`;
    };
    expect(await run()).toContain('State: ready.');
    expect(await run('--check')).toBe('0 handoff: PR #2: body ok');
    const file = join(cwd, 'handoff.md');
    await writeFile(file, 'State: half done.\nFriction: none\n');
    expect(await run('--write', file)).toBe('0 handoff: updated PR #2');
    expect(await run('--pr', '2')).toContain('State: half done.');
    expect(await run('--stack')).toBe(
      '0 handoff: stack updated in PR #2\nhandoff: stack updated in PR #3',
    );
    expect(await run('--stack')).toBe(
      '0 handoff: every stack section is current',
    );
    expect((await checkPrBody(cwd, RULES, env)).findings).toEqual([]);
  });

  test('a token the server repeats in its refusal is cut out', async () => {
    const wrong = 'ab'.repeat(20);
    const other = codeHost({ cwd, env: { ...env, FORGEJO_TOKEN: wrong } });
    const message = await refusal(other.pullRequest(2, DESCRIPTION));
    expect(message).toContain('401');
    expect(message).not.toContain(wrong);
  });

  // The last two in this order: the repo moves, then all that was said is searched.
  test('a moved repo is an error, not a request to another address', async () => {
    await api('PATCH', `repos/${repo}`, { name: `${name}-moved` });
    expect(await refusal(host.pullRequest(2, DESCRIPTION))).toBe(
      `GET repos/${repo}/pulls/2: 301 the repo has another address now; redirects are not followed`,
    );
  });

  test('no output holds the token', () => {
    expect(said.length).toBeGreaterThan(8);
    expect(said.join('\n')).not.toContain(token);
  });
});

interface Server {
  readonly url: string;
  readonly token: string;
  readonly stop: () => Promise<void>;
}
