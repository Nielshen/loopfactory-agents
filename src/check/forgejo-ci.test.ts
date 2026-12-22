/**
 * `check` in Forgejo Actions: a repo checked out as its runner does (the
 * pull request's head, detached, full history) with the variables and the
 * event file Forgejo 15 writes. Their shapes come from its source
 * (docs/specs/forgejo.md), not from a recorded run.
 */
import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ciHost, isPullRequestRun } from '../host/ci.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { agentPullRequest } from '../toolchains/runner.ts';
import { branchName } from './branch.ts';
import { checkFrozen } from './frozen.ts';
import { prBody } from './pr-body.ts';
import { checkPrTitle, prTitle } from './pr-title.ts';
import { baseCommit, exec } from './shared.ts';

async function git(cwd: string, ...args: string[]): Promise<string> {
  const identity = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  const result = await exec(['git', ...identity, ...args], { cwd });
  if (result.code !== 0)
    throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

async function put(root: string, file: string, text: string): Promise<void> {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), text);
}

async function commit(root: string, file: string, body = ''): Promise<string> {
  await put(root, file, `${file}\n`);
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', `feat: ${file}${body}`);
  return git(root, 'rev-parse', 'HEAD');
}

/** Every variable twice, as the runner sets it (`withGithubEnv`). */
function runnerEnv(
  values: Record<string, string>,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries({ ACTIONS: 'true', ...values }).flatMap(([key, value]) => [
      [`FORGEJO_${key}`, value],
      [`GITHUB_${key}`, value],
    ]),
  );
}

/**
 * `main`, `feat/below` on it and `feat/x` (two commits) on that; `main` has
 * moved on since. The job for the pull request of `feat/x` onto `target`.
 */
async function job(
  target: string,
  options: { title?: string; depth?: number; trailer?: string } = {},
): Promise<Job> {
  const origin = await testTempDir('forgejo-origin-');
  await git(origin, 'init', '-q', '-b', 'main');
  const start = await commit(origin, 'acceptance/cart.test.ts');
  await git(origin, 'switch', '-q', '-c', 'feat/below');
  const below = await commit(origin, 'below.ts');
  await git(origin, 'switch', '-q', '-c', 'feat/x');
  await git(origin, 'rm', '-q', 'acceptance/cart.test.ts');
  await commit(origin, 'first.ts', options.trailer ?? '');
  const head = await commit(origin, 'second.ts');
  await git(origin, 'switch', '-q', 'main');
  await commit(origin, 'later.ts');

  const root = join(await testTempDir('forgejo-job-'), 'repo');
  const depth =
    options.depth === undefined ? [] : ['--depth', String(options.depth)];
  await git(
    origin,
    'clone',
    '-q',
    '--no-single-branch',
    ...depth,
    `file://${origin}`,
    root,
  );
  await git(root, 'checkout', '-q', '--detach', head);
  const event = join(root, '.git', 'event.json');
  await writeFile(
    event,
    JSON.stringify({
      action: 'synchronized',
      number: 7,
      pull_request: {
        number: 7,
        title: options.title ?? 'feat: x',
        body: '## Summary\n\nx\n',
        state: 'open',
        draft: false,
        mergeable: true,
        merged: false,
        base: { label: target, ref: target, sha: start, repo_id: 1 },
        head: { label: 'feat/x', ref: 'feat/x', sha: head, repo_id: 1 },
        merge_base: start,
      },
      commit_id: head,
    }),
  );
  return {
    root,
    start,
    below,
    env: runnerEnv({
      EVENT_NAME: 'pull_request',
      EVENT_PATH: event,
      BASE_REF: target,
      HEAD_REF: 'feat/x',
      REF: 'refs/pull/7/head',
      SHA: head,
    }),
  };
}

describe('the host of a CI job', () => {
  test('is Forgejo when its variable is set, though it sets GITHUB_ACTIONS too', () => {
    expect(ciHost(runnerEnv({}))).toBe('forgejo');
    expect(ciHost({ GITHUB_ACTIONS: 'true' })).toBe('github');
    expect(ciHost({})).toBeUndefined();
  });

  test('a run without a target branch checks no pull request, whatever the event is called', () => {
    const push = runnerEnv({ EVENT_NAME: 'push', BASE_REF: '' });
    expect(isPullRequestRun(push)).toBe(false);
    const called = runnerEnv({ EVENT_NAME: 'workflow_call', BASE_REF: 'main' });
    expect(isPullRequestRun(called)).toBe(true);
  });
});

describe('the base commit of a pull request on Forgejo', () => {
  test('is the merge base with the target branch, so every commit is compared', async () => {
    const onMain = await job('main');
    expect(await baseCommit(onMain.root, onMain.env)).toBe(onMain.start);
    const stacked = await job('feat/below');
    expect(await baseCommit(stacked.root, stacked.env)).toBe(stacked.below);
  });

  test('is the same in a called workflow, and with the target merged in by hand', async () => {
    const { root, env, start } = await job('main');
    const called = { ...env, ...runnerEnv({ EVENT_NAME: 'workflow_call' }) };
    expect(await baseCommit(root, called)).toBe(start);
    const main = await git(root, 'rev-parse', 'origin/main');
    await git(root, 'merge', '-q', '--no-edit', 'origin/main');
    expect(await baseCommit(root, env)).toBe(main);
  });

  test('is none without the history, never a commit of the pull request', async () => {
    const { root, env } = await job('main', { depth: 1 });
    expect(await baseCommit(root, env)).toBeUndefined();
    const gone = { ...env, ...runnerEnv({ BASE_REF: 'gone' }) };
    expect(await baseCommit((await job('main')).root, gone)).toBeUndefined();
  });

  test('is the merge base with main on a push', async () => {
    const { root, env, start } = await job('main');
    const push = { ...env, ...runnerEnv({ EVENT_NAME: 'push', BASE_REF: '' }) };
    expect(await baseCommit(root, push)).toBe(start);
  });

  test('on GitHub stays the first parent of the merge commit', async () => {
    const { root } = await job('main');
    const env = {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_BASE_REF: 'main',
    };
    expect(await baseCommit(root, env)).toBe(
      await git(root, 'rev-parse', 'HEAD^1'),
    );
  });

  test('lets a rule see a change of the first of two commits', async () => {
    const { root, env } = await job('main');
    expect((await checkFrozen(root, env)).notices.join('\n')).toContain(
      'acceptance/cart.test.ts',
    );
  });

  test('finds an agent commit below the head, and says yes when it cannot see', async () => {
    const trailer = '\n\nClaude-Session: https://example.com/session';
    const agent = await job('main', { trailer });
    expect(await agentPullRequest(agent.root, agent.env)).toBe(true);
    const person = await job('main');
    expect(await agentPullRequest(person.root, person.env)).toBe(false);
    const shallow = await job('main', { depth: 1 });
    expect(await agentPullRequest(shallow.root, shallow.env)).toBe(true);
  });
});

describe('the pull request of a Forgejo event', () => {
  test('gives the title, the body and the branch', async () => {
    const { root, env } = await job('main');
    expect(await prTitle({ env, root })).toBe('feat: x');
    expect(await prBody(root, env)).toEqual({
      body: '## Summary\n\nx\n',
      head: 'feat/x',
    });
    expect(await branchName(root, env)).toBe('feat/x');
  });

  test('a draft passes pr-title without its prefix; its title must still be a header', async () => {
    for (const title of ['WIP: feat: x', '[WIP] feat: x', 'wip:feat: x']) {
      const { root, env } = await job('main', { title });
      expect(await prTitle({ env, root })).toBe('feat: x');
    }
    const { root, env } = await job('main', { title: 'WIP: some work' });
    expect(checkPrTitle(await prTitle({ env, root })).findings).toHaveLength(1);
  });

  test('on GitHub the prefix stays, and is red', async () => {
    const { root, env } = await job('main', { title: 'WIP: feat: x' });
    const github = { ...env, FORGEJO_ACTIONS: undefined };
    const title = await prTitle({ env: github, root });
    expect(title).toBe('WIP: feat: x');
    expect(checkPrTitle(title).findings).toHaveLength(1);
  });
});

interface Job {
  readonly root: string;
  /** The commit `feat/below` started from, and the head of `feat/below`. */
  readonly start: string;
  readonly below: string;
  readonly env: Record<string, string | undefined>;
}
