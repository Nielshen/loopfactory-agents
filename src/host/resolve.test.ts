/** Which server a call goes to, and where the token never goes. */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkPrBody } from '../check/pr-body.ts';
import { checkTitle, prTitle } from '../check/pr-title.ts';
import { childEnv, exec } from '../check/shared.ts';
import { handoff } from '../handoff.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { DESCRIPTION } from './code-host.ts';
import type { DescriptionHost } from './code-host.ts';
import { fakeForgejo } from './fake-forgejo.ts';
import { request } from './forgejo-api.ts';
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
    const origins = [
      'https://github.com/octo/app.git',
      'git@github.com:octo/app.git',
      'work:octo/app.git',
      'ssh://git@ssh.github.com:443/octo/app.git',
      'git+ssh://git@github.com/octo/app.git',
      'git://github.com/octo/app.git',
      'https://octo.ghe.com/octo/app.git',
      'file:///srv/git/app.git',
      '/srv/git/app.git',
      undefined,
    ];
    // At once: each starts several programs, and a busy machine is slow at that.
    const outcomes = await Promise.all(
      origins.map(async (origin) => outcome(origin, { FORGEJO_URL: fake.url })),
    );
    expect(outcomes).toEqual(origins.map(() => 'gh'));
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
    for (const scheme of ['git', 'git+ssh', 'ssh'])
      expect(
        await outcome(`${scheme}://code.example.org:29418/octo/app`),
      ).toStartWith('the server of origin: code.example.org is not github.com');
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

  test('is not asked over plain http through a proxy', async () => {
    const vars = { FORGEJO_URL: fake.url, HTTP_PROXY: 'http://127.0.0.1:9' };
    const origin = `${fake.url}/octo/none`;
    expect(await outcome(origin, vars)).toStartWith(
      'HTTP_PROXY: the token would go to the proxy in the clear',
    );
    const direct = { ...vars, NO_PROXY: 'example.org, 127.0.0.1' };
    expect(await outcome(origin, direct)).toStartWith(
      'GET repos/octo/none: 404',
    );
    // Bun follows `no_proxy` when both are set.
    const both = { ...direct, no_proxy: 'example.org' };
    expect(await outcome(origin, both)).toStartWith('HTTP_PROXY: ');
  });

  test('is named by the rules that skip because of it', async () => {
    const { cwd, env } = await checkout('https://code.example.org/octo/app');
    const reason = 'code.example.org is not github.com';
    const rules = { headings: [], handoff: false };
    const body = (await checkPrBody(cwd, rules, env)).notices;
    expect(body).toHaveLength(2);
    expect(body[0]).toContain(reason);
    expect(body[1]).toBe('no pull request body: skipped');
    const title = (await checkTitle(prTitle({ env, root: cwd }))).notices;
    expect(title).toHaveLength(2);
    expect(title[0]).toContain(reason);
    expect(title[1]).toBe('no pull request title: skipped');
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

describe('a child process', () => {
  test('is started without the token everywhere in the CLI', async () => {
    const source = join(import.meta.dir, '..');
    const starts: string[] = [];
    const others: string[] = [];
    for (const file of new Bun.Glob('**/*.ts').scanSync(source)) {
      if (/\.test\.ts$|\/fake-|test-preload/.test(file)) continue;
      const text = await readFile(join(source, file), 'utf8');
      const before = starts.length;
      if (/child_process|Bun\.\$|\bspawn(?:Sync)?\b[^()]*\} = Bun/.test(text))
        others.push(file);
      for (const [call] of text.matchAll(
        /^.*Bun\.spawn(?:Sync)?\([\s\S]*?^ *\}\);?$/gm,
      ))
        starts.push(
          /env: (?:childEnv|withoutToken)\(|\.\.\.withoutToken\(/.test(call)
            ? 'without'
            : file,
        );
      // A start in a form the search above does not read.
      if (
        text.split(/Bun\.spawn(?:Sync)?\(/).length - 1 >
        starts.length - before
      )
        others.push(file);
      if (/\.launch\((?!\{\s*env: withoutToken\()/.test(text))
        others.push(file);
    }
    expect(others).toEqual([]);
    // The review sandbox passes a list of names of its own, without this one.
    expect(starts.filter((start) => start !== 'without')).toEqual([
      'review-external/sandbox.ts',
    ]);
    expect(starts.length).toBeGreaterThan(10);
    expect(childEnv({ A: '1', FORGEJO_TOKEN: TOKEN })).toEqual({ A: '1' });
  });
});

describe('the Forgejo client', () => {
  const newRepo = async (name: string): Promise<Response> =>
    fetch(`${fake.url}/api/v1/user/repos`, {
      method: 'POST',
      headers: { authorization: `token ${TOKEN}` },
      body: JSON.stringify({ name }),
    });

  test('reads every page once, whatever its size; the PR of a fork is on a branch, never of it', async () => {
    await newRepo('paged');
    for (const [head, base] of [
      ['feat/a', 'main'],
      ['feat/b', 'feat/a'],
      ['feat/c', 'feat/a'],
    ] as const)
      fake.addPull('octo/paged', { head, base });
    const fork = { head: 'feat/a', base: 'feat/a', fork: true };
    fake.addPull('octo/paged', fork);
    const { cwd, env } = await checkout(`${fake.url}/octo/paged.git`);
    const host = codeHost({ cwd, env: { ...env, FORGEJO_URL: fake.url } });
    const from = fake.requests.length;
    const onto = await host.pullRequestsOnto('feat/a', DESCRIPTION);
    expect(onto.map((pr) => pr.number)).toEqual([4, 3, 2]);
    expect((await host.pullRequest('feat/a', DESCRIPTION))?.number).toBe(1);
    expect(fake.requests.slice(from)).toEqual(
      [1, 2, 3, 4].map(
        (page) => `GET repos/octo/paged/pulls?state=open&limit=50&page=${page}`,
      ),
    );
  });

  /** A repo with one PR per title from `feat/a`, the first `closed` of them closed. */
  async function repoWith(
    name: string,
    titles: readonly string[],
    closed = 0,
  ): Promise<{ host: DescriptionHost; warned: string[] }> {
    await newRepo(name);
    for (const [index, title] of titles.entries())
      fake.addPull(`octo/${name}`, {
        head: title === 'other' ? 'feat/other' : 'feat/a',
        base: 'main',
        title,
        state: index < closed ? 'closed' : 'open',
      });
    const { cwd, env } = await checkout(`${fake.url}/octo/${name}`);
    const warned: string[] = [];
    const host = codeHost({
      cwd,
      env: { ...env, FORGEJO_URL: fake.url },
      warn: (line) => warned.push(line),
    });
    return { host, warned };
  }

  test('takes the newest of several open PRs and says so; a hole in the list is an error', async () => {
    const { host, warned } = await repoWith('several', ['x', 'x']);
    expect((await host.pullRequest('feat/a', DESCRIPTION))?.number).toBe(2);
    expect(warned).toEqual(['feat/a has several open PRs; taking #2, not #1']);
    const { host: torn } = await repoWith('torn', ['x', 'broken']);
    expect(torn.pullRequestsOnto('main', DESCRIPTION)).rejects.toThrow(
      'GET repos/octo/torn/pulls: returned an entry without content',
    );
  });

  test('stops at the first closed PR of a branch, asks for none when only an open one counts', async () => {
    const { host } = await repoWith('closed', ['x', 'x', 'other'], 3);
    let from = fake.requests.length;
    expect(
      await host.pullRequest(undefined, DESCRIPTION, 'open'),
    ).toBeUndefined();
    expect(fake.requests.slice(from)).toEqual([
      'GET repos/octo/closed/pulls?state=open&limit=50&page=1',
    ]);
    from = fake.requests.length;
    expect((await host.pullRequest('feat/a', DESCRIPTION))?.number).toBe(2);
    expect(fake.requests.slice(from)).toEqual([
      'GET repos/octo/closed/pulls?state=closed&limit=50&page=1',
      'GET repos/octo/closed/pulls?state=closed&limit=50&page=2',
    ]);
  });

  test('ends a list that takes too many requests with an error', async () => {
    const titles = Array.from({ length: 41 }, () => 'other');
    const { host } = await repoWith('long', titles);
    expect(host.pullRequestsOnto('main', DESCRIPTION)).rejects.toThrow(
      'the list is longer than 40 pages; only so many are read',
    );
    const old = await repoWith('old', titles, titles.length);
    expect(old.host.pullRequest('feat/a', DESCRIPTION)).rejects.toThrow(
      'GET repos/octo/old/pulls: none found among the newest 40; no more are read',
    );
  });

  test('prints nothing of an answer that is not from Forgejo', async () => {
    const env = { FORGEJO_TOKEN: TOKEN };
    const server = { cwd: '/', env, api: `${fake.url}/api/v1`, repo: 'x/y' };
    const answer = await request(server, 'GET', 'repos/octo/proxied');
    expect(answer.status).toBe(502);
    expect(answer.message).toBe('an answer that is not from Forgejo');
  });

  test('gives the token to no child process, and says when there is none', async () => {
    await newRepo('app');
    fake.addPull('octo/app', { head: 'feat/a', base: 'main' });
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
