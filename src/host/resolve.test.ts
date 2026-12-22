/** Which server a call goes to, and where the token never goes. */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { handoff } from '../handoff.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { DESCRIPTION } from './code-host.ts';
import { fakeForgejo } from './fake-forgejo.ts';
import { codeHost } from './resolve.ts';

const TOKEN = 'fa'.repeat(20);
/** The fake gives one entry a page, whatever is asked for. */
const fake = fakeForgejo(TOKEN, 1);
const { host: address } = new URL(fake.url);

afterAll(async () => fake.stop());

/**
 * A checkout whose `origin` is `url`. Its `gh`, `ssh` and `git` note their
 * environment; `gh` answers PR 7, and the SSH alias `work` is github.com.
 */
async function checkout(url: string | undefined): Promise<Checkout> {
  const root = await testTempDir('resolve-host-');
  const cwd = join(root, 'app');
  const bin = join(root, 'bin');
  const seen = join(root, 'environment');
  await mkdir(cwd);
  await mkdir(bin);
  const git = Bun.which('git') ?? 'git';
  const pr =
    '{"number":7,"url":"","state":"OPEN","body":"","title":"","baseRefName":"","headRefName":""}';
  for (const [name, line] of [
    ['gh', `echo '${pr}'`],
    ['git', `exec "${git}" "$@"`],
    [
      'ssh',
      'case "$3" in work) echo "hostname github.com";; *) echo "hostname $3";; esac',
    ],
  ])
    await writeFile(
      join(bin, name ?? ''),
      `#!/bin/sh\nenv >> "${seen}"\n${line ?? ''}\n`,
      { mode: 0o755 },
    );
  await exec(['git', 'init', '-q', '-b', 'feat/a'], { cwd });
  if (url !== undefined)
    await exec(['git', 'remote', 'add', 'origin', url], { cwd });
  return {
    cwd,
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: root, FORGEJO_TOKEN: TOKEN },
    seen: async () => readFile(seen, 'utf8'),
  };
}

/** Where a call ends: the PR `gh` answers, or the error. */
async function outcome(
  origin: string | undefined,
  vars: Record<string, string> = {},
): Promise<string> {
  const { cwd, env } = await checkout(origin);
  const host = codeHost({ cwd, env: { ...env, ...vars } });
  try {
    const pr = await host.pullRequest(1, DESCRIPTION);
    return pr?.number === 7 ? 'gh' : 'no PR';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe('the server of a checkout', () => {
  test('is GitHub for github.com, its SSH aliases, GH_HOST and a repo without a server', async () => {
    for (const origin of [
      'https://github.com/octo/app.git',
      'git@github.com:octo/app.git',
      'work:octo/app.git',
      'ssh://git@ssh.github.com:443/octo/app.git',
      '/srv/git/app.git',
      undefined,
    ])
      expect(await outcome(origin, { FORGEJO_URL: fake.url })).toBe('gh');
    const own = 'https://github.example.org/octo/app';
    expect(await outcome(own, { GH_HOST: 'github.example.org' })).toBe('gh');
    const ci = { GITHUB_ACTIONS: 'true' };
    expect(await outcome('https://code.example.org/octo/app', ci)).toBe('gh');
  });

  test('is not guessed for another host', async () => {
    const origin = 'git@code.example.org:octo/app.git';
    expect(await outcome(origin)).toBe(
      'the server of origin: code.example.org is not github.com; set FORGEJO_URL to its address if it runs Forgejo (GH_HOST for a GitHub server)',
    );
    expect(await outcome(origin, { FORGEJO_URL: fake.url })).toBe(
      'FORGEJO_URL: it names 127.0.0.1, but origin is on code.example.org',
    );
    expect(
      await outcome('https://code.example.org:8443/octo/app', {
        FORGEJO_URL: 'https://code.example.org',
      }),
    ).toBe(
      'FORGEJO_URL: it names code.example.org, but origin is on code.example.org:8443',
    );
  });

  test('takes only a safe address', async () => {
    const origin = 'https://code.example.org/octo/app';
    expect(
      await outcome(origin, { FORGEJO_URL: 'http://code.example.org' }),
    ).toContain('not an https address');
    const login = `https://octo:${TOKEN}@code.example.org`;
    const refused = await outcome(origin, { FORGEJO_URL: login });
    expect(refused).toContain('it holds a login');
    expect(refused).not.toContain(TOKEN);
    expect(await outcome(origin, { FORGEJO_URL: 'code' })).toContain(
      'not an http address',
    );
  });

  test('in Forgejo Actions is the one of the runner, if origin is on it too', async () => {
    const env = {
      FORGEJO_ACTIONS: 'true',
      GITHUB_ACTIONS: 'true',
      FORGEJO_API_URL: `${fake.url}/api/v1`,
      FORGEJO_REPOSITORY: 'octo/none',
    };
    expect(await outcome(`${fake.url}/octo/none`, env)).toBe(
      "GET repos/octo/none: 404 The target couldn't be found.",
    );
    expect(await outcome('https://code.example.org/octo/none', env)).toBe(
      `FORGEJO_API_URL: it names ${address}, but origin is on code.example.org`,
    );
    expect(await outcome(undefined, env)).toContain('origin is on no server');
  });
});

describe('the Forgejo client', () => {
  const api = async (path: string, body: unknown): Promise<Response> =>
    fetch(`${fake.url}/api/v1/${path}`, {
      method: 'POST',
      headers: { authorization: `token ${TOKEN}` },
      body: JSON.stringify(body),
    });

  test('reads every page once, whatever its size, and leaves forks out', async () => {
    await api('user/repos', { name: 'paged' });
    for (const [head, base] of [
      ['feat/a', 'main'],
      ['feat/b', 'feat/a'],
      ['feat/c', 'feat/a'],
    ])
      await api('repos/octo/paged/pulls', { head, base, title: 'x', body: '' });
    fake.addForkPull('octo/paged', 'feat/a', 'feat/a');
    const { cwd, env } = await checkout(`${fake.url}/octo/paged.git`);
    const host = codeHost({ cwd, env: { ...env, FORGEJO_URL: fake.url } });
    const from = fake.requests.length;
    const onto = await host.pullRequestsOnto('feat/a', DESCRIPTION);
    expect(onto.map((pr) => pr.number)).toEqual([3, 2]);
    expect((await host.pullRequest('feat/a', DESCRIPTION))?.number).toBe(1);
    expect(fake.requests.slice(from)).toEqual(
      [1, 2, 3, 4].map(
        (page) => `GET repos/octo/paged/pulls?state=open&limit=50&page=${page}`,
      ),
    );
  });

  test('gives the token to no child process, and says when there is none', async () => {
    await api('user/repos', { name: 'app' });
    await api('repos/octo/app/pulls', {
      head: 'feat/a',
      base: 'main',
      title: 'x',
      body: '',
    });
    const { cwd, env, seen } = await checkout(`${fake.url}/octo/app.git`);
    const said: string[] = [];
    const io = {
      log: (line: string) => said.push(line),
      error: (line: string) => said.push(line),
    };
    const run = async (token: string): Promise<number> =>
      handoff([], io, cwd, {
        ...env,
        FORGEJO_URL: fake.url,
        FORGEJO_TOKEN: token,
      });
    expect(await run(TOKEN)).toBe(0);
    expect(await run('')).toBe(1);
    expect(await run(`${TOKEN}\n`)).toBe(1);
    expect(said.slice(-2)).toEqual([
      'handoff: FORGEJO_TOKEN: not set',
      'handoff: FORGEJO_TOKEN: not a token',
    ]);
    const environments = await seen();
    expect(environments).toContain('FORGEJO_URL=');
    expect(environments).not.toContain(TOKEN);
    expect(said.join('\n')).not.toContain(TOKEN);
  });
});

interface Checkout {
  readonly cwd: string;
  readonly env: Record<string, string>;
  /** What the programs it started saw as their environment. */
  readonly seen: () => Promise<string>;
}
