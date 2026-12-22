/**
 * The whole loop on Forgejo with the verbs an agent calls, against the
 * servers of `test-forgejo.ts`: two stacked pull requests are opened, marked
 * ready and merged, and what must stop a merge stops it. The tests of a
 * server build on each other, in this order.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec, isRecord } from '../check/shared.ts';
import { handoff } from '../handoff.ts';
import { withoutGitMaintenance } from '../machine/test-git.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { stackMerge } from '../stack-merge.ts';
import { stack } from '../stack.ts';
import { sweep } from '../sweep.ts';
import type { ForgejoHost } from './code-host.ts';
import { HostError } from './code-host.ts';
import { resolveHost } from './resolve.ts';
import { forgejoServers } from './test-forgejo.ts';

const SLOW = 120_000;
const DAY_MS = 86_400_000;
const CHECK = 'check / check (pull_request)';
const BODY =
  '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: ready.\nFriction: none\n<!-- handoff:end -->\n';

describe.each(forgejoServers())('the loop on Forgejo, %s', (_name, start) => {
  const server = start();
  const { url, token, api, fake } = server;
  const stamp = Date.now().toString(36);
  const org = `lf-org-${stamp}`;
  const repo = `${org}/app`;
  const pulls = `repos/${repo}/pulls`;
  const said: string[] = [];
  const io = {
    log: (line: string) => said.push(line),
    error: (line: string) => said.push(line),
  };
  let root = '';
  let cwd = '';
  let env: Record<string, string | undefined> = {};
  let host: ForgejoHost;

  const git = async (args: readonly string[], dir = cwd): Promise<string> => {
    const result = await exec(['git', ...args], { cwd: dir, env });
    if (result.code !== 0)
      throw new Error(`${args.join(' ')}: ${result.stderr}`);
    return result.stdout.trim();
  };
  /** The exit code of `verb` and all it printed. */
  const run = async (verb: () => Promise<number>): Promise<string> => {
    const before = said.length;
    const code = await verb();
    return `${code} ${said.slice(before).join('\n')}`;
  };
  const merge = async (...args: string[]): Promise<string> =>
    run(async () =>
      stackMerge(args, io, cwd, env, {
        // Long enough for a real server to work out whether a PR merges.
        sleep: async (ms) => Bun.sleep(fake === undefined ? ms / 4 : 0),
        mergeCheck: [['git', 'status']],
      }),
    );
  const verb = async (args: readonly string[], dir = cwd): Promise<string> =>
    run(async () => stack(args, io, dir, env));
  const worktree = (name: string): string => join(root, name);
  /** `branch` with one commit, in a worktree of its own, opened as a draft. */
  const open = async (name: string, base: string): Promise<string> => {
    const dir = worktree(name);
    const from = base === 'main' ? 'origin/main' : base;
    await git(['worktree', 'add', '-q', '-b', `feat/${name}`, dir, from]);
    await writeFile(join(dir, `${name}.ts`), `export const ${name} = 1;\n`);
    await git(['add', '.'], dir);
    await git(['commit', '-qm', `feat: ${name}`], dir);
    const body = join(root, 'body.md');
    await writeFile(body, BODY);
    const about = ['--title', `feat: ${name}`, '--body', body];
    return verb(['open', ...about, '--base', base], dir);
  };
  const headOf = async (number: number): Promise<string> => {
    const { head } = await api('GET', `${pulls}/${number}`);
    return isRecord(head) ? String(head.sha) : '';
  };
  const post = async (number: number, state: string, context = CHECK) =>
    api('POST', `repos/${repo}/statuses/${await headOf(number)}`, {
      context,
      state,
    });
  const refusal = async (call: Promise<unknown>): Promise<string> => {
    try {
      await call;
    } catch (error) {
      if (error instanceof HostError) return error.message;
      throw error;
    }
    throw new Error('the call was answered');
  };

  beforeAll(async () => {
    const { login } = await api('GET', 'user');
    await api('POST', 'orgs', { username: org });
    const settings = { name: 'app', auto_init: true, default_branch: 'main' };
    await api('POST', `orgs/${org}/repos`, { ...settings, private: true });
    await api('PATCH', `repos/${repo}`, {
      default_delete_branch_after_merge: true,
    });
    root = await testTempDir('forgejo-stack-');
    cwd = join(root, 'app');
    await mkdir(cwd);
    await mkdir(join(root, 'bin'));
    if (fake !== undefined)
      await writeFile(
        join(root, 'bin', 'git'),
        `#!/bin/sh\n${fake.gitWith()}\n`,
        { mode: 0o755 },
      );
    // The login of git, which is not the token the client has.
    const basic = btoa(`${String(login)}:${token}`);
    env = withoutGitMaintenance({
      PATH: `${join(root, 'bin')}:${process.env.PATH ?? ''}`,
      HOME: root,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: `http.${url}/.extraHeader`,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
      FORGEJO_URL: url,
      FORGEJO_TOKEN: token,
    });
    await git(['init', '-q', '-b', 'main']);
    await git(['remote', 'add', 'origin', `${url}/${repo}.git`]);
    await git(['fetch', '-q', 'origin']);
    await git(['reset', '-q', '--hard', 'origin/main']);
    const found = await resolveHost({ cwd, env });
    if (found.name !== 'Forgejo') throw new Error('not Forgejo');
    host = found;
  }, SLOW);

  afterAll(async () => {
    await api('DELETE', `repos/${repo}`);
    await api('DELETE', `orgs/${org}`);
    await fake?.stop();
  });

  test(
    'stack open pushes the branch and opens a draft, once',
    async () => {
      expect(await open('a', 'main')).toBe(
        `0 stack open: feat/a → ${url}/${repo}/pulls/1 (draft, base main)`,
      );
      expect(await open('b', 'feat/a')).toBe(
        `0 stack open: feat/b → ${url}/${repo}/pulls/2 (draft, base feat/a)`,
      );
      const again = [
        'open',
        '--title',
        'feat: a',
        '--body',
        join(root, 'body.md'),
      ];
      expect(await verb(again, worktree('a'))).toBe(
        `0 stack open: feat/a already has ${url}/${repo}/pulls/1`,
      );
      expect(await verb(again)).toBe(
        '1 stack open: main is no branch for a PR; switch to the one with the work',
      );
      const { title, draft, body } = await api('GET', `${pulls}/1`);
      expect({ title, draft, body }).toEqual({
        title: 'WIP: feat: a',
        draft: true,
        body: BODY,
      });
    },
    SLOW,
  );

  test(
    'a draft is not merged; stack ready ends it',
    async () => {
      expect(await merge('1')).toStartWith('1 stack merge: #1 is a draft');
      for (const number of ['1', '2'])
        expect(await verb(['ready', number])).toBe(
          `0 stack ready: #${number} is ready for review`,
        );
      expect((await api('GET', `${pulls}/1`)).title).toBe('feat: a');
      expect(await verb(['ready', '99'])).toContain('there is no such PR');
    },
    SLOW,
  );

  test(
    'a missing, pending or red required status stops the merge, here and on the server',
    async () => {
      const blocked = '1 stack merge: Forgejo blocks merging #1 for now';
      const refused = 'Not all required status checks successful';
      const direct = async (): Promise<string> =>
        refusal(host.mergePullRequest(1, await headOf(1), 60_000));
      expect(await merge('1')).toStartWith(blocked);
      await api('POST', `repos/${repo}/branch_protections`, {
        rule_name: 'main',
        enable_push: true,
        enable_status_check: true,
        status_check_contexts: ['check / *'],
      });
      await post(1, 'success', 'another');
      expect(await merge('1')).toStartWith(blocked);
      expect(await direct()).toContain(refused);
      await post(1, 'pending');
      expect(await merge('1')).toStartWith(blocked);
      await post(1, 'failure');
      expect(await merge('1')).toStartWith(
        '1 stack merge: a check of #1 failed',
      );
      expect(await direct()).toContain(refused);
      expect((await api('GET', `${pulls}/1`)).merged).toBe(false);
    },
    SLOW,
  );

  test(
    'a red status that is not required stops it here',
    async () => {
      await post(1, 'success');
      await post(1, 'warning', 'another');
      expect(await merge('1')).toStartWith(
        '1 stack merge: a check of #1 failed',
      );
      await post(1, 'success', 'another');
    },
    SLOW,
  );

  test(
    'a head that moved is not merged',
    async () => {
      const stale = await git(['rev-parse', 'origin/main']);
      expect(await refusal(host.mergePullRequest(1, stale, 60_000))).toContain(
        `POST ${pulls}/1/merge: 409 head out of date`,
      );
      expect((await api('GET', `${pulls}/1`)).merged).toBe(false);
    },
    SLOW,
  );

  test(
    'no work of a public repo or of an author outside trustedAccounts lands',
    async () => {
      await api('PATCH', `repos/${repo}`, { private: false });
      expect(await merge('1')).toStartWith('1 stack merge: the repo is public');
      await api('PATCH', `repos/${repo}`, { private: true });
      const config = join(cwd, 'harness.config.ts');
      await writeFile(
        config,
        'export default { trustedAccounts: [987654] };\n',
      );
      expect(await merge('1')).toContain('who is not in trustedAccounts');
      await git(['clean', '-fdq']);
      if (fake === undefined) return;
      fake.setAuthor(repo, 1, true);
      expect(await merge('1')).toContain(
        '#1 is by mallory (user ID 77), who is no member of the organisation',
      );
      fake.setAuthor(repo, 1, false);
    },
    SLOW,
  );

  test(
    'the stack lands from the bottom: branch deleted, child retargeted and restacked',
    async () => {
      const first = await merge('1');
      expect(first).toStartWith('0 ');
      expect(first).toContain('stack merge: restacked #2 (feat/b)');
      expect(first).toEndWith('stack merge: next bottom PR: #2 (feat/b).');
      expect((await api('GET', `${pulls}/1`)).merged).toBe(true);
      const { base } = await api('GET', `${pulls}/2`);
      expect(isRecord(base) ? base.ref : undefined).toBe('main');
      expect(await git(['ls-remote', 'origin', 'refs/heads/feat/a'])).toBe('');
      expect(await merge('2')).toStartWith(
        '1 stack merge: Forgejo blocks merging #2 for now',
      );
      await post(2, 'success');
      const last = await merge('2');
      expect(last).toStartWith('0 ');
      expect(last).toEndWith('stack merge: the stack is fully merged.');
      await git(['fetch', '-q', 'origin']);
      const files = await git(['ls-tree', '--name-only', 'origin/main']);
      for (const file of ['README.md', 'a.ts', 'b.ts'])
        expect(files.split('\n')).toContain(file);
    },
    SLOW,
  );

  test(
    'delete-branch keeps a branch with a PR on it',
    async () => {
      await open('c', 'main');
      await open('d', 'feat/c');
      expect(await verb(['delete-branch', 'feat/c'])).toBe(
        `1 stack delete-branch: refusing to delete feat/c: the open PRs stacked on it would lose their base. Retarget them first, then run again:\n  #4 (feat/d): set the target branch to main on ${url}/${repo}/pulls/4`,
      );
      expect(await verb(['delete-branch', 'main'])).toContain('never deleted');
      await host.editPullRequest(4, { base: 'main' });
      expect(await verb(['delete-branch', 'feat/c'])).toBe(
        '0 stack delete-branch: deleted feat/c on Forgejo',
      );
      expect(await git(['ls-remote', 'origin', 'refs/heads/feat/c'])).toBe('');
    },
    SLOW,
  );

  test(
    'handoff --body prints and replaces the whole description',
    async () => {
      const dir = worktree('d');
      const body = async (...args: string[]): Promise<string> =>
        run(async () => handoff(['--body', ...args], io, dir, env));
      expect(await body()).toBe(`0 ${BODY}`);
      const file = join(root, 'new.md');
      await writeFile(file, BODY.replace('x', 'Größe $HOME'));
      expect(await body(file)).toBe('0 handoff: updated PR #4');
      expect(await body('--pr', '4')).toContain('Größe $HOME');
      await writeFile(file, '\n');
      expect(await body(file)).toBe('1 handoff: the body is empty');
    },
    SLOW,
  );

  test(
    'sweep finds the worktrees of merged PRs',
    async () => {
      const now = Date.now() + DAY_MS;
      const listed = await run(async () => sweep([], io, cwd, env, now));
      for (const [branch, verdict] of [
        ['feat/a', 'remove'],
        ['feat/b', 'remove'],
        ['feat/d', 'keep'],
      ] as const)
        expect(listed).toMatch(new RegExp(`${verdict} .* ${branch} `));
    },
    SLOW,
  );

  test('no output holds the token', () => {
    expect(said.length).toBeGreaterThan(20);
    expect(said.join('\n')).not.toContain(token);
  });
});
