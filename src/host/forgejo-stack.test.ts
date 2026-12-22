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
/** A merge for when the checks pass. */
const LATER = { Do: 'squash', merge_when_checks_succeed: true };
const CHECK = 'check / check (pull_request)';
const BODY =
  '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: ready.\nFriction: none\n<!-- handoff:end -->\n';

describe.each(forgejoServers())('the loop on Forgejo, %s', (_name, start) => {
  const server = start();
  const { url, token, other, api, apiOfOther, fake } = server;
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
  /** What git and the client of the second user get. */
  let envOfOther: Record<string, string | undefined> = {};
  let stranger = '';
  let host: ForgejoHost;

  const git = async (
    args: readonly string[],
    dir = cwd,
    as = env,
  ): Promise<string> => {
    const result = await exec(['git', ...args], { cwd: dir, env: as });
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
  const merge = async (pr: number | string, check = ''): Promise<string> =>
    run(async () =>
      stackMerge([String(pr)], io, cwd, env, {
        // Long enough for a real server to work out whether a PR merges.
        sleep: async (ms) => Bun.sleep(fake === undefined ? ms / 4 : 0),
        mergeCheck: [check === '' ? ['git', 'status'] : ['bun', check]],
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
  const post = async (
    number: number,
    state: string,
    context = CHECK,
    as = api,
  ) =>
    as('POST', `repos/${repo}/statuses/${await headOf(number)}`, {
      context,
      state,
    });
  const requires = async (...names: readonly string[]): Promise<unknown> =>
    api('PATCH', `repos/${repo}/branch_protections/main`, {
      status_check_contexts: names,
    });
  /** Ends the job on the commit that is checked out in `dir`, once it waits. */
  const runJobOn = async (dir: string): Promise<void> => {
    const sha = await git(['rev-parse', 'HEAD'], dir);
    const runs = `repos/${repo}/actions/runs?limit=9&page=1&head_sha=${sha}`;
    await until(async () => {
      const { workflow_runs: list } = await api('GET', runs);
      if (!Array.isArray(list) || list.length === 0)
        throw new Error('no run yet');
    });
    await until(async () => server.runJob(repo, 'success'));
  };
  const isMerged = async (number: number): Promise<unknown> =>
    (await api('GET', `${pulls}/${number}`)).merged;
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
      has_actions: true,
    });
    stranger = String((await apiOfOther('GET', 'user')).login);
    await api('PUT', `repos/${repo}/collaborators/${stranger}`, {
      permission: 'write',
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
    const own = btoa(`${String(login)}:${token}`);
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
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${own}`,
      FORGEJO_URL: url,
      FORGEJO_TOKEN: token,
    });
    const basic = btoa(`${stranger}:${other}`);
    envOfOther = {
      ...env,
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
    };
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
      // Whoever may write can post any status.
      await post(1, 'success', CHECK, apiOfOther);
      const ignored = `the success of "${CHECK}" does not count: ${stranger} (user ID`;
      expect(await merge('1')).toContain(ignored);
      await api('POST', `repos/${repo}/branch_protections`, {
        rule_name: 'main',
        enable_push: true,
        enable_status_check: true,
        status_check_contexts: ['check / *'],
      });
      await post(1, 'success', 'another');
      expect(await merge('1')).toContain(ignored);
      await post(1, 'pending');
      expect(await merge('1')).toStartWith(blocked);
      expect(await direct()).toContain(refused);
      // To the server the newest is right, whoever posted it.
      await post(1, 'success', CHECK, apiOfOther);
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
    'what someone else pushed to a branch is not merged, whoever the commit names',
    async () => {
      const dir = worktree('a');
      const before = await git(['rev-parse', 'HEAD'], dir);
      const push = [
        'push',
        '-q',
        '--force',
        'origin',
        'HEAD:refs/heads/feat/a',
      ];
      await git(['commit', '-q', '--amend', '-m', 'feat: a, forged'], dir);
      await git(push, dir, envOfOther);
      while ((await headOf(1)) === before) await Bun.sleep(100);
      await post(1, 'success');
      const refused = `stack merge: ${stranger} (user ID`;
      expect(await merge('1')).toContain(refused);
      expect(await merge('1')).toContain('the head of #1, and is no member');
      // The same commit pushed by a member, but to another branch.
      await git(['push', '-q', 'origin', 'HEAD:refs/heads/copy'], dir);
      expect(await merge('1')).toStartWith(`1 ${refused}`);
      expect(await isMerged(1)).toBe(false);
      await git(['reset', '-q', '--hard', before], dir);
      await git(push, dir);
      while ((await headOf(1)) !== before) await Bun.sleep(100);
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
      // One of a fork counts too.
      await apiOfOther('POST', `repos/${repo}/forks`, {});
      const fork = { branch: 'main', new_branch: 'fork', content: '' };
      const file = `repos/${stranger}/app/contents/fork.ts`;
      await until(async () => apiOfOther('POST', file, fork));
      const { number } = await apiOfOther('POST', pulls, {
        head: `${stranger}:fork`,
        base: 'feat/c',
        title: 'feat: fork',
      });
      expect(number).toBe(5);
      expect(await verb(['delete-branch', 'feat/c'])).toContain(
        `\n  #5 (fork): set the target branch to main on ${url}/${repo}/pulls/5`,
      );
      await api('PATCH', `${pulls}/5`, { state: 'closed' });
      expect(await verb(['delete-branch', 'feat/c'])).toBe(
        `0 stack delete-branch: deleted feat/c on Forgejo; that closes its open PR ${url}/${repo}/pulls/3`,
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
    'what changes during the check of the merge result stops the merge',
    async () => {
      await open('e', 'main');
      await api('PATCH', `${pulls}/6`, { title: 'WIP: [WIP] feat: e' });
      await verb(['ready', '6']);
      expect(await api('GET', `${pulls}/6`)).toMatchObject({
        title: 'feat: e',
        draft: false,
      });
      await post(6, 'success');
      // The check runs once main has moved.
      await api('POST', `repos/${repo}/contents/moved.ts`, {
        branch: 'main',
        content: '',
        message: 'feat: moved',
      });
      const during = async (
        method: string,
        path: string,
        body: unknown,
      ): Promise<string> => {
        const script = join(root, 'during.ts');
        const headers = {
          authorization: `token ${token}`,
          'content-type': 'application/json',
        };
        const init = { method, headers, body: JSON.stringify(body) };
        await writeFile(
          script,
          `const { ok } = await fetch(${JSON.stringify(`${url}/api/v1/${path}`)}, ${JSON.stringify(init)});\nprocess.exit(ok ? 0 : 1);\n`,
        );
        return merge(6, script);
      };
      const status = `repos/${repo}/statuses/${await headOf(6)}`;
      const red = { context: CHECK, state: 'failure' };
      expect(await during('POST', status, red)).toContain(
        '\nstack merge: a check of #6 failed',
      );
      await post(6, 'success');
      const moved = { base: 'feat/d' };
      expect(await during('PATCH', `${pulls}/6`, moved)).toContain(
        '\nstack merge: the base of #6 is feat/d, not main',
      );
      await api('PATCH', `${pulls}/6`, { base: 'main' });
      expect(await isMerged(6)).toBe(false);
    },
    SLOW,
  );

  test(
    'a merge that someone scheduled is cancelled right before ours',
    async () => {
      // Forgejo merges a PR it calls ready as soon as another status comes.
      await requires('check / *', 'never');
      await post(6, 'success');
      await until(async () => apiOfOther('POST', `${pulls}/6/merge`, LATER));
      if (fake === undefined) await Bun.sleep(1000);
      await requires('check / *');
      // Whoever may not merge cannot cancel it either.
      const only = async (isLimited: boolean): Promise<unknown> =>
        api('PATCH', `repos/${repo}/branch_protections/main`, {
          enable_merge_whitelist: isLimited,
          merge_whitelist_usernames: isLimited ? [stranger] : [],
        });
      await only(true);
      const refused = await merge(6);
      expect(refused).toContain(
        '\nstack merge: cannot tell that no merge of #6 is scheduled, or cancel it',
      );
      expect(refused).toContain(`DELETE ${pulls}/6/merge: 403 `);
      expect(await isMerged(6)).toBe(false);
      await only(false);
      const merged = await merge(6);
      expect(merged).toStartWith('0 ');
      expect(merged).toContain(
        'cancelled the merge of #6 that was scheduled on Forgejo',
      );
    },
    SLOW,
  );

  test(
    'a success counts once Forgejo Actions ran the job, not when someone says so',
    async () => {
      const workflow =
        'name: check\non: pull_request\njobs:\n  check:\n    runs-on: none\n    steps:\n      - run: "true"\n';
      const path = '.forgejo%2Fworkflows%2Fcheck.yml';
      await api('POST', `repos/${repo}/contents/${path}`, {
        branch: 'main',
        content: btoa(workflow),
        message: 'ci: check',
      });
      await git(['fetch', '-q', 'origin']);
      await open('f', 'main');
      await verb(['ready', '7']);
      const statuses = `repos/${repo}/commits/${await headOf(7)}/status`;
      if (fake === undefined)
        await until(async () => {
          const { total_count: count } = await api('GET', statuses);
          if (count !== 1) throw new Error('no job yet');
        });
      const blocked = '1 stack merge: Forgejo blocks merging #7 for now';
      expect(await merge(7)).toStartWith(blocked);
      await post(7, 'success', CHECK, apiOfOther);
      expect(await merge(7)).toStartWith(blocked);
      await server.runJob(repo, 'failure');
      const red = '1 stack merge: a check of #7 failed';
      expect(await merge(7)).toStartWith(red);
      // The same commit for a pull request of someone else, onto their base.
      const dir = worktree('f');
      for (const ref of [
        'origin/main:refs/heads/own',
        'HEAD:refs/heads/theirs',
      ])
        await git(['push', '-q', 'origin', ref], dir, envOfOther);
      const theirs = { head: 'theirs', base: 'own', title: 'feat: f' };
      const { number } = await until(async () =>
        apiOfOther('POST', pulls, theirs),
      );
      expect(number).toBe(8);
      await until(async () => server.runJob(repo, 'success'));
      expect(await headOf(8)).toBe(await headOf(7));
      expect(await merge(7)).toStartWith(red);
      // Nor does a run count that they start for this one.
      await apiOfOther('PATCH', `${pulls}/7`, { state: 'closed' });
      await apiOfOther('PATCH', `${pulls}/7`, { state: 'open' });
      await until(async () => server.runJob(repo, 'success'));
      expect(await merge(7)).toStartWith(red);
      // Nor one against a base they set for a while.
      const before = await headOf(7);
      await apiOfOther('PATCH', `${pulls}/7`, { base: 'own' });
      await git(['commit', '-q', '--allow-empty', '-m', 'fix: f'], dir);
      await git(['push', '-q', 'origin', 'feat/f'], dir);
      while ((await headOf(7)) === before) await Bun.sleep(100);
      await runJobOn(dir);
      await apiOfOther('PATCH', `${pulls}/7`, { base: 'main' });
      expect(await merge(7)).toContain(
        'is not the newest one for this pull request and its current base',
      );
      await api('PATCH', `${pulls}/7`, { state: 'closed' });
      await api('PATCH', `${pulls}/7`, { state: 'open' });
      await until(async () => server.runJob(repo, 'success'));
      expect(await merge(7)).toStartWith('0 ');
    },
    SLOW,
  );

  test(
    'the checks of a restacked PR run for its new base, also when the merge leaves the branch below',
    async () => {
      const keep = { default_delete_branch_after_merge: false };
      await api('PATCH', `repos/${repo}`, keep);
      await git(['fetch', '-q', 'origin']);
      await open('g', 'main');
      await open('h', 'feat/g');
      for (const number of ['9', '10']) await verb(['ready', number]);
      await until(async () => server.runJob(repo, 'success'));
      await until(async () => apiOfOther('POST', `${pulls}/10/merge`, LATER));
      const first = await merge(9);
      expect(first).toContain('stack merge: restacked #10 (feat/h)');
      expect(first).toContain('cancelled the merge of #10');
      await runJobOn(worktree('h'));
      expect(await merge(10)).toStartWith('0 ');
      expect(await git(['ls-remote', 'origin', 'refs/heads/feat/g'])).not.toBe(
        '',
      );
    },
    SLOW,
  );

  test.each([
    { below: 'i', above: 'j', first: 11, deletes: true, isListed: false },
    { below: 'k', above: 'l', first: 13, deletes: false, isListed: false },
    { below: 'm', above: 'n', first: 15, deletes: false, isListed: true },
  ])(
    'a run again restacks what a failed push left on main: %o',
    async ({ below, above, first, deletes, isListed }) => {
      const upper = first + 1;
      await api('PATCH', `repos/${repo}`, {
        default_delete_branch_after_merge: deletes,
      });
      await git(['fetch', '-q', 'origin']);
      await open(below, 'main');
      await open(above, `feat/${below}`);
      for (const number of [first, upper])
        await verb(['ready', String(number)]);
      if (isListed)
        await handoff(['--stack', '--pr', String(first)], io, cwd, env);
      await until(async () => server.runJob(repo, 'success'));
      await git(['config', 'remote.origin.pushurl', join(root, 'nowhere')]);
      const failed = await merge(first);
      await git(['config', '--unset', 'remote.origin.pushurl']);
      expect(failed).toStartWith('1 ');
      expect(failed).toContain(`Stopped at: restack #${upper}`);
      expect(failed.includes('wrote the stack list')).toBe(!isListed);
      expect(await isMerged(first)).toBe(true);
      expect(await api('GET', `${pulls}/${upper}`)).toMatchObject({
        base: { ref: 'main' },
      });
      const again = await merge(first);
      expect(again).toStartWith('0 ');
      expect(again).toContain(`stack merge: restacked #${upper}`);
      expect(again).not.toContain('fully merged');
      await runJobOn(worktree(above));
      expect(await merge(upper)).toStartWith('0 ');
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

/** What `call` says, asked again while a server that works in the background refuses it. */
async function until<T>(call: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1)
    try {
      return await call();
    } catch (error) {
      if (tries === 20) throw error;
      await Bun.sleep(500);
    }
}
