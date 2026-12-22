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
import { checkBase } from './base.ts';
import { branchName } from './branch.ts';
import { forgejoPins } from './forgejo-pins.ts';
import { checkFrozen } from './frozen.ts';
import { checkPins } from './pins.ts';
import { prBody } from './pr-body.ts';
import { checkPrTitle, prTitle } from './pr-title.ts';
import { baseCommit, exec } from './shared.ts';
import { checkWorkflows } from './workflows.ts';

const SHA = 'c0ffee0'.padEnd(40, '1');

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
    Object.entries({
      ACTIONS: 'true',
      SERVER_URL: 'https://code.example.org',
      ...values,
    }).flatMap(([key, value]) => [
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

  test('stays GitHub on github.com, whatever a file of the pull request sets', () => {
    expect(
      ciHost({
        GITHUB_ACTIONS: 'true',
        GITHUB_SERVER_URL: 'https://github.com',
        FORGEJO_ACTIONS: 'true',
      }),
    ).toBe('github');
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

  test('is asked for: a pull request run without one is red on both hosts', async () => {
    const full = await job('main');
    expect((await checkBase(full.root, full.env)).findings).toEqual([]);
    const { root, env } = await job('main', { depth: 1 });
    const red = async (vars: typeof env): Promise<string[]> =>
      (await checkBase(root, vars)).findings.map(({ message }) => message);
    expect((await red(env)).join('\n')).toContain('fetch-depth: 0');
    const github = {
      GITHUB_ACTIONS: 'true',
      GITHUB_EVENT_NAME: 'pull_request',
    };
    expect((await red(github)).join('\n')).toContain('fetch-depth: 2');
    expect(await red({ ...github, GITHUB_EVENT_NAME: 'push' })).toEqual([]);
    expect(await red({ ...github, GITHUB_EVENT_NAME: 'merge_group' })).toEqual(
      [],
    );
    expect(await red({})).toEqual([]);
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

describe('workflows of Forgejo', () => {
  const step = (uses: string): string =>
    `on: pull_request\njobs:\n  check:\n    steps:\n      - uses: ${uses}\n`;

  test('are held to pins and triggers in every subfolder, without a permissions block', async () => {
    const root = await testTempDir('forgejo-workflows-');
    const pinned = `https://code.example.org/actions/checkout@${SHA}`;
    await put(root, '.forgejo/workflows/check.yml', step(pinned));
    expect((await checkWorkflows(root)).findings).toEqual([]);

    await put(root, '.forgejo/workflows/deep/a.yml', step('a/b@v1'));
    await put(
      root,
      '.gitea/workflows/b.yaml',
      'on: [push, pull_request_target]\njobs: {}\n',
    );
    await put(
      root,
      '.forgejo/actions/setup/action.yml',
      'runs:\n  steps:\n    - uses: c/d@main\n',
    );
    const { findings } = await checkWorkflows(root);
    expect(findings.map((finding) => finding.file)).toEqual([
      '.forgejo/workflows/deep/a.yml',
      '.forgejo/actions/setup/action.yml',
      '.gitea/workflows/b.yaml',
    ]);
    expect(findings[2]?.message).toStartWith('pull_request_target runs with');
  });

  test("on GitHub's side the permissions block stays required", async () => {
    const root = await testTempDir('forgejo-workflows-');
    await put(root, '.github/workflows/check.yml', step(`a/b@${SHA}`));
    expect((await checkWorkflows(root)).findings).toHaveLength(1);
  });
});

describe('pins of a product on Forgejo', () => {
  const REPO = 'octo/harness';
  const OWN = 'jobs:\n  check:\n    steps:\n      - run: bun run check\n';
  const calls = (sha: string, host = ''): string =>
    `jobs:\n  check:\n    uses: ${host}${REPO}/.github/workflows/check.yml@${sha} # v0.2.0\n`;

  async function messages(files: Record<string, string>): Promise<string[]> {
    const root = await testTempDir('forgejo-pins-');
    const source = { source: 'github', repo: REPO, ref: 'v0.2.0' };
    const product = {
      'package.json': JSON.stringify({
        devDependencies: { '@nielshen/loopfactory': '0.2.0' },
      }),
      '.claude/settings.json': JSON.stringify({
        extraKnownMarketplaces: { loopfactory: { source } },
      }),
      'renovate.json': JSON.stringify({
        extends: [`github>${REPO}//renovate/default#v0.2.0`],
      }),
    };
    for (const [file, text] of Object.entries({ ...product, ...files }))
      await put(root, file, text);
    const result = await checkPins(root, {
      harness: { repo: REPO, version: '0.2.0' },
      resolveTag: async () => Promise.resolve(SHA),
    });
    return result.findings.map(
      (finding) => `${finding.file ?? ''}: ${finding.message}`,
    );
  }

  test('a check workflow that runs the installed harness needs no workflow pin', async () => {
    expect(await messages({ '.forgejo/workflows/check.yml': OWN })).toEqual([]);
  });

  test("one that calls the harness's workflow is held to the same release", async () => {
    const other = 'a'.repeat(40);
    const file = '.forgejo/workflows/check.yml';
    const host = 'https://code.example.org/';
    expect(await messages({ [file]: calls(SHA, host) })).toEqual([]);
    expect(await messages({ [file]: calls(other, host) })).toEqual([
      `${file}: the Forgejo workflow pin (job check) aaaaaaaaaaaa is not the commit of v0.2.0 (c0ffee011111)`,
    ]);
  });

  test('no spelling of the call hides a wrong commit', async () => {
    const other = 'a'.repeat(40);
    const file = '.forgejo/workflows/check.yml';
    const path = `${REPO}/.github/workflows/check.yml`;
    const own = `${REPO}/.forgejo/workflows/check.yml`;
    for (const uses of [
      `"${path}@${other}"`,
      `'${path}@${other}'`,
      `http://code.example.org/${path}@${other}`,
      `https://example.org/git/${path}@${other}`,
      `https://code.example.org/${own}@${other}`,
    ]) {
      const text = `jobs:\n  own:\n    steps:\n      - run: bun run check\n  check:\n    uses: ${uses} # v0.2.0\n`;
      expect(await messages({ [file]: text })).toEqual([
        `${file}: the Forgejo workflow pin (job check) aaaaaaaaaaaa is not the commit of v0.2.0 (c0ffee011111)`,
      ]);
      expect(await messages({ [file]: text.replaceAll(other, SHA) })).toEqual(
        [],
      );
    }
    const second = `${calls(SHA)}  again:\n    uses: ${path}@${other} # v0.2.0\n`;
    expect((await messages({ [file]: second })).join()).toContain(
      '(job again)',
    );
    const branch = `jobs:\n  check:\n    uses: ${path}@main\n`;
    expect((await messages({ [file]: branch })).join()).toContain(
      'full 40-character commit SHA',
    );
  });

  test('only a call of the harness counts as its check', async () => {
    const file = '.forgejo/workflows/check.yml';
    const step = (run: string): string =>
      `jobs:\n  check:\n    steps:\n      - run: ${run}\n`;
    for (const run of [
      'bun run check',
      'bun run --silent check --only rules',
      'bunx loopfactory check',
      'cd app && bun run check',
    ])
      expect(await messages({ [file]: step(run) })).toEqual([]);
    for (const run of [
      'cargo check',
      'ruff check .',
      'git check-ignore x',
      'echo skip check',
      'bun run check-types',
      'bun run check:fast',
      'make verify',
    ])
      expect((await messages({ [file]: step(run) })).join()).toContain(
        'the check workflow runs no check that can be seen',
      );
  });

  test('a workflow or action of the repo itself is a notice, not a finding', () => {
    for (const text of [
      'jobs:\n  check:\n    uses: ./.forgejo/workflows/other.yml\n',
      'jobs:\n  check:\n    steps:\n      - uses: ./.forgejo/actions/check\n',
    ]) {
      const { problems, notices } = forgejoPins(text);
      expect(problems).toEqual([]);
      expect(notices.join()).toContain('is not read here');
    }
    expect(forgejoPins(OWN).notices).toEqual([]);
  });

  test('a call that cannot be read and a file without a check are red', async () => {
    const file = '.forgejo/workflows/check.yml';
    for (const uses of [`${REPO}@${SHA}`, `[a, b]`, `check.yml@${SHA}`])
      expect(
        (
          await messages({ [file]: `jobs:\n  check:\n    uses: ${uses}\n` })
        ).join(),
      ).toContain('job check: the workflow it calls cannot be read');
    for (const text of ['', 'on: push\n', 'jobs: [\n'])
      expect(await messages({ [file]: text })).toEqual([
        `${file}: the check workflow cannot be read: no mapping of jobs`,
      ]);
    for (const text of [
      'jobs: {}\n',
      'jobs:\n  check:\n    steps:\n      - run: |\n          # bun run check\n          true\n',
    ])
      expect((await messages({ [file]: text })).join()).toContain(
        'the check workflow runs no check',
      );
  });

  test("GitHub's workflow keeps its pin beside Forgejo's, and is missed without either", async () => {
    const github = '.github/workflows/check.yml';
    const missing = `${github}: no workflow pin on a vX.Y.Z tag or a full commit SHA of the harness`;
    expect(
      await messages({ [github]: OWN, '.forgejo/workflows/check.yml': OWN }),
    ).toEqual([missing]);
    expect(await messages({})).toEqual([missing]);
    expect(
      await messages({
        [github]: calls(SHA),
        '.forgejo/workflows/check.yml': OWN,
      }),
    ).toEqual([]);
  });
});

interface Job {
  readonly root: string;
  /** The commit `feat/below` started from, and the head of `feat/below`. */
  readonly start: string;
  readonly below: string;
  readonly env: Record<string, string | undefined>;
}
