/**
 * The exact arguments of every `gh` call the verbs behind the host seam make
 * (docs/specs/forgejo.md, step 2): what a verb asks GitHub for is pinned here,
 * so a change behind the seam cannot change it unseen.
 */
import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Io } from '../check.ts';
import { checkPrBody } from '../check/pr-body.ts';
import { prTitle } from '../check/pr-title.ts';
import { handoff } from '../handoff.ts';
import { stackMerge } from '../stack-merge.ts';
import { stack } from '../stack.ts';
import { fakeGithub } from '../stack/fake-github.ts';
import type { FakeGithub } from '../stack/fake-github.ts';
import { tempRepo } from '../stack/test-repo.ts';
import type { TempRepo } from '../stack/test-repo.ts';
import { sweep } from '../sweep.ts';

/** Git fixtures and fake `gh` calls take seconds; more under load. */
const SLOW = 60_000;
const BODY =
  '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: ready.\nFriction: none\n<!-- handoff:end -->\n';
const DESCRIPTION = 'number,url,state,body,title,baseRefName,headRefName';
const MERGE_VIEW =
  'number,state,isDraft,isCrossRepository,baseRefName,headRefName,headRefOid,mergeable,mergeStateStatus,mergeCommit,body,statusCheckRollup';
const REPO = 'repos/{owner}/{repo}';
const SILENT = {
  log: (): void => undefined,
  error: (): void => undefined,
};

/** `feat/a` (PR #1) under `feat/b` (PR #2), which is checked out in the worktree `b`. */
async function pair(): Promise<Pair> {
  const gh = await fakeGithub('lf-gh-arguments-');
  const log = await wrapGh(gh.root);
  const worktree = join(gh.root, 'b');
  for (const [branch, base] of [
    ['feat/a', 'main'],
    ['feat/b', 'feat/a'],
  ] as const) {
    await gh.git(['switch', '--quiet', '-c', branch, base]);
    await writeFile(join(gh.repo, `${branch.slice(5)}.ts`), 'export {};\n');
    await gh.git(['add', '.']);
    await gh.git(['commit', '--quiet', '-m', `feat: ${branch}`]);
    await gh.git(['push', '--quiet', 'origin', branch]);
    await gh.addPr({
      title: `feat: ${branch}`,
      body: BODY,
      baseRefName: base,
      headRefName: branch,
    });
  }
  await gh.git(['switch', '--quiet', 'feat/a']);
  await gh.git(['worktree', 'add', '--quiet', worktree, 'feat/b']);
  return {
    gh,
    worktree,
    repos: async () =>
      new Set((await readFile(log, 'utf8')).split('\n').slice(0, -1)),
  };
}

/**
 * Puts a script before the fake `gh` of `root`, which logs arguments only: it
 * notes the repo each call names in GH_REPO, in the file it returns, and fails
 * the calls that match the pattern GH_FAILS with the words of GH_SAYS.
 */
async function wrapGh(root: string): Promise<string> {
  const bin = join(root, 'bin');
  const log = join(root, 'gh-repos');
  await rename(join(bin, 'gh'), join(bin, 'fake'));
  await writeFile(
    join(bin, 'gh'),
    [
      '#!/bin/sh',
      `echo "$GH_REPO" >> "${log}"`,
      'case "$*" in $GH_FAILS) echo "${GH_SAYS:-boom}" >&2; exit 1;; esac',
      `exec "${join(bin, 'fake')}" "$@"`,
      '',
    ].join('\n'),
  );
  await chmod(join(bin, 'gh'), 0o755);
  return log;
}

/** A repo with the plan `shop`, whose task T1 has a branch with a commit. */
async function planned(): Promise<TempRepo> {
  const repo = await tempRepo('lf-gh-arguments-');
  const specs = join(repo.repo, 'docs', 'specs');
  await mkdir(specs, { recursive: true });
  await writeFile(
    join(specs, 'shop.md'),
    '---\ntype: spec\ntitle: "Shop"\n---\n\n# Shop\n\n- AC-1: A cart.\n',
  );
  await writeFile(
    join(specs, 'shop.plan.yaml'),
    'tasks:\n  - id: T1\n    goal: A cart\n    files: [src/cart.ts]\n    interface: "add(): void"\n    covers: [AC-1]\n',
  );
  await repo.git(['add', '.']);
  await repo.git(['commit', '--quiet', '-m', 'docs: plan']);
  await repo.git(['push', '--quiet', 'origin', 'main']);
  await stack(['init', 'shop'], SILENT, repo.repo, repo.env);
  const worktree = `${repo.repo}.worktrees/shop-t1`;
  await repo.git(['commit', '--quiet', '--allow-empty', '-m', 'x'], worktree);
  return repo;
}

/** The calls as lines: an argument with a space is quoted, a temp file has no folder. */
function lines(calls: readonly (readonly string[])[]): string[] {
  return calls.map((call) =>
    call
      .map((arg) => arg.replace(/^body=@.*\/(?=[^/]+$)/, 'body=@…/'))
      .map((arg) => (/\s/.test(arg) || arg === '' ? JSON.stringify(arg) : arg))
      .join(' '),
  );
}

async function handoffCalls(...args: string[]): Promise<string[]> {
  const { gh } = await pair();
  await handoff(args, SILENT, gh.repo, gh.env);
  return lines(await gh.calls());
}

describe('the gh calls of handoff', () => {
  const view = (ref: string): string => `pr view ${ref} --json ${DESCRIPTION}`;
  const onto = (base: string): string =>
    `pr list --base ${base} --state open --limit 1000 --json ${DESCRIPTION}`;
  const patch = (number: number): string =>
    `api -X PATCH ${REPO}/pulls/${number} -F body=@…/body.md --silent`;

  test(
    'reading, checking and writing',
    async () => {
      expect(await handoffCalls()).toEqual([view('feat/a')]);
      expect(await handoffCalls('--pr', '2')).toEqual([view('2')]);
      expect(await handoffCalls('--check', '--pr', '1')).toEqual([
        view('1'),
        onto('feat/a'),
      ]);
      const { gh } = await pair();
      const file = join(gh.root, 'handoff.md');
      await writeFile(file, 'State: T1 done.\nFriction: none\n');
      expect(await handoff(['--write', file], SILENT, gh.repo, gh.env)).toBe(0);
      expect(lines(await gh.calls())).toEqual([
        view('feat/a'),
        onto('feat/a'),
        patch(1),
      ]);
    },
    SLOW,
  );

  test(
    '--stack walks both ways, then writes every PR',
    async () => {
      expect(await handoffCalls('--stack')).toEqual([
        view('feat/a'),
        view('main'),
        onto('feat/a'),
        onto('feat/b'),
        patch(1),
        patch(2),
      ]);
    },
    SLOW,
  );

  test(
    '--line asks for the PRs of the commit',
    async () => {
      const { gh } = await pair();
      const sha = await gh.git(['rev-parse', 'feat/a']);
      await gh.update({ number: 1, pr: { mergeCommit: sha } });
      await handoff(['--line', 'a.ts:1'], SILENT, gh.repo, gh.env);
      expect(lines(await gh.calls())).toEqual([
        `api ${REPO}/commits/${sha}/pulls --jq .[].number`,
        view('1'),
      ]);
    },
    SLOW,
  );
});

describe('the gh calls of the pull request rules', () => {
  test(
    'pr-title and pr-body read the PR of the checked-out branch',
    async () => {
      const { gh } = await pair();
      const before = process.env.PATH;
      const { FAKE_GH_STATE } = gh.env;
      Object.assign(process.env, { PATH: gh.env.PATH, FAKE_GH_STATE });
      try {
        await prTitle({ env: gh.env, root: gh.repo });
      } finally {
        process.env.PATH = before;
        delete process.env.FAKE_GH_STATE;
      }
      const rules = { headings: ['Summary'], handoff: true };
      await checkPrBody(gh.repo, rules, gh.env);
      expect(lines(await gh.calls())).toEqual([
        'pr view --json title --jq .title',
        'pr view --json body,headRefName,state',
        `pr list --base feat/a --state open --limit 1000 --json ${DESCRIPTION}`,
      ]);
    },
    SLOW,
  );

  test(
    'pr-body is skipped when gh fails, and stops on an answer it cannot read',
    async () => {
      const { gh } = await pair();
      const rules = { headings: ['Summary'], handoff: true };
      const failing = { ...gh.env, GH_FAILS: 'pr view*' };
      expect(await checkPrBody(gh.repo, rules, failing)).toMatchObject({
        findings: [],
        notices: ['no pull request body: skipped'],
      });
      await writeFile(join(gh.root, 'bin', 'gh'), '#!/bin/sh\necho "<html>"\n');
      expect(checkPrBody(gh.repo, rules, gh.env)).rejects.toThrow(SyntaxError);
    },
    SLOW,
  );
});

describe('the gh calls of stack and sweep', () => {
  test(
    'open looks for an open PR, then creates a draft; --repo goes to both',
    async () => {
      const repo = await planned();
      const args = ['open', 'shop', 'T1', '--repo', 'octo/app'];
      expect(await stack(args, SILENT, repo.repo, repo.env)).toBe(0);
      const calls = await repo.ghCalls();
      const body = calls[1]?.[calls[1].indexOf('--body') + 1] ?? '';
      expect(body).toStartWith('Task T1 of `shop`');
      expect(lines(calls)).toEqual([
        `pr list --head feat/shop-t1 --state open --json url --jq ".[0].url // \\"\\"" --repo octo/app`,
        `pr create --draft --base main --head feat/shop-t1 --title "feat: a cart (shop T1)" --body ${JSON.stringify(body)} --repo octo/app`,
      ]);
    },
    SLOW,
  );

  test(
    'open without a plan makes the same calls for the checked-out branch, ready one',
    async () => {
      const repo = await tempRepo('lf-gh-arguments-');
      await repo.git(['switch', '--quiet', '-c', 'feat/a']);
      const file = join(repo.root, 'body.md');
      await writeFile(file, 'the body\n');
      const run = async (...args: string[]): Promise<string> => {
        const said: string[] = [];
        const say = (line: string): number => said.push(line);
        const io = { log: say, error: say };
        const code = await stack(args, io, repo.repo, repo.env);
        return `${code} ${said.join('\n')}`;
      };
      const named = ['open', '--title', 'feat: a', '--body', file];
      expect(await run(...named)).toBe(
        '1 stack open: feat/a has no commit that origin/main lacks',
      );
      expect(await repo.git(['ls-remote', 'origin', 'feat/a'])).toBe('');
      await repo.git(['commit', '--quiet', '--allow-empty', '-m', 'x']);
      expect(await run(...named, '--repo', 'octo/app')).toBe(
        '0 stack open: feat/a → https://github.com/example/app/pull/1 (draft, base main)',
      );
      expect(await run('ready', '#1', '--repo', 'octo/app')).toBe(
        '0 stack ready: #1 is ready for review',
      );
      const list =
        'pr list --head feat/a --state open --json url --jq ".[0].url // \\"\\""';
      expect(lines(await repo.ghCalls())).toEqual([
        list,
        `${list} --repo octo/app`,
        'pr create --draft --base main --head feat/a --title "feat: a" --body "the body\\n" --repo octo/app',
        'pr ready 1',
      ]);
      expect(await run('open', '--title', 'a', '--body', file)).toContain(
        'is not a Conventional Commit header',
      );
      await writeFile(file, ' \n');
      expect(await run(...named)).toContain('the body is empty');
      for (const wrong of [
        ['open', '--title', 'feat: a'],
        [...named, '--base'],
        [...named, '--draft', 'x'],
        ['ready'],
        ['ready', '1', '2'],
      ])
        expect(await run(...wrong)).toStartWith('2 ');
    },
    SLOW,
  );

  test(
    'delete-branch asks for the default branch, the stacked PRs and the own base',
    async () => {
      const onto = (base: string): string =>
        `pr list --base ${base} --state open --limit 1000 --json ${DESCRIPTION}`;
      const { gh, repos } = await pair();
      const remove = async (branch: string): Promise<number> =>
        stack(
          ['delete-branch', branch, '--repo', 'octo/app'],
          SILENT,
          gh.repo,
          gh.env,
        );
      expect(await remove('feat/a')).toBe(1);
      expect(await remove('feat/b')).toBe(0);
      expect(lines(await gh.calls())).toEqual([
        `api ${REPO}`,
        onto('feat/a'),
        'pr list --head feat/a --state all --limit 1000 --json number,baseRefName',
        `api ${REPO}`,
        onto('feat/b'),
        `api -X DELETE ${REPO}/git/refs/heads/feat/b --silent`,
      ]);
      expect(await repos()).toEqual(new Set(['octo/app']));
    },
    SLOW,
  );

  test(
    'merge lands the bottom PR, writes the stack and retargets the next',
    async () => {
      const { gh, worktree, repos } = await pair();
      const heads = await Promise.all(
        ['feat/a', 'feat/b'].map((branch) => gh.git(['rev-parse', branch])),
      );
      const code = await stackMerge(
        ['1', '--repo', 'octo/app'],
        SILENT,
        gh.repo,
        gh.env,
        { sleep: async () => Promise.resolve() },
      );
      expect(code).toBe(0);
      const view = (ref: string): string =>
        `pr view ${ref} --json ${MERGE_VIEW}`;
      const describe = (ref: string): string =>
        `pr view ${ref} --json ${DESCRIPTION}`;
      const pushes = (branch: string): string =>
        `api ${REPO}/activity?ref=refs%2Fheads%2Ffeat%2F${branch}&per_page=100`;
      expect(heads).toHaveLength(2);
      expect(await gh.git(['status', '--porcelain'], worktree)).toBe('');
      expect(lines(await gh.calls())).toEqual([
        // The plan: the chain, the PR above, who may be merged for.
        view('1'),
        'pr list --base feat/a --state open --limit 1000 --json number',
        view('2'),
        `api ${REPO}`,
        `api ${REPO}/pulls/1`,
        pushes('b'),
        // The stack lists, which alone name the PRs once #1 is merged.
        view('1'),
        view('2'),
        `api -X PATCH ${REPO}/pulls/1 -F body=@…/body.md --silent`,
        `api -X PATCH ${REPO}/pulls/2 -F body=@…/body.md --silent`,
        // The merge, once GitHub shows the head and finished checks.
        view('1'),
        view('1'),
        pushes('a'),
        // Once more, right before: what changed since stops the merge.
        view('1'),
        `pr merge 1 --squash --match-head-commit ${heads[0] ?? ''}`,
        view('1'),
        // The restack of the PR above, then a look at its stack section.
        view('2'),
        'pr edit 2 --base main',
        view('2'),
        describe('2'),
        describe('main'),
        `pr list --base feat/b --state open --limit 1000 --json ${DESCRIPTION}`,
      ]);
      expect(await repos()).toEqual(new Set(['octo/app']));
    },
    SLOW,
  );

  test(
    'sweep asks for the PRs of each branch',
    async () => {
      const { gh } = await pair();
      expect(await sweep([], SILENT, gh.repo, gh.env)).toBe(0);
      expect(lines(await gh.calls())).toEqual([
        'pr list --head feat/b --state all --limit 1000 --json number,headRefName,headRefOid,state',
      ]);
    },
    SLOW,
  );
});

describe('a failing gh call', () => {
  /** The exit code and error lines of `run` on a fresh pair whose `gh` fails on `fails`. */
  async function errors(
    fails: string,
    run: (gh: FakeGithub, io: Io, env: FakeGithub['env']) => Promise<number>,
  ): Promise<string> {
    const { gh } = await pair();
    const lines: string[] = [];
    const io = {
      log: (): void => undefined,
      error: (l: string) => lines.push(l),
    };
    const code = await run(gh, io, { ...gh.env, GH_FAILS: fails });
    return `${code} ${lines.join('\n')}`;
  }

  const handoffOn =
    (...args: string[]) =>
    async (gh: FakeGithub, io: Io, env: FakeGithub['env']): Promise<number> =>
      handoff(args, io, gh.repo, env);
  const mergeOn = async (
    gh: FakeGithub,
    io: Io,
    env: FakeGithub['env'],
  ): Promise<number> =>
    stackMerge(['1'], io, gh.repo, env, {
      sleep: async () => Promise.resolve(),
    });
  const removeOn = async (
    gh: FakeGithub,
    io: Io,
    env: FakeGithub['env'],
  ): Promise<number> => stack(['delete-branch', 'feat/b'], io, gh.repo, env);

  test(
    'keeps the words of handoff',
    async () => {
      expect(await errors('pr view*', handoffOn())).toBe(
        '1 handoff: gh pr view feat/a: boom',
      );
      expect(await errors('pr list*', handoffOn('--check'))).toBe(
        '1 handoff: gh pr list: boom',
      );
      expect(await errors('*PATCH*', handoffOn('--stack'))).toBe(
        '1 handoff: gh api -X: boom',
      );
      expect(await errors('*commits*', handoffOn('--line', 'a.ts:1'))).toBe(
        '1 handoff: gh api: boom',
      );
    },
    SLOW,
  );

  test(
    'a commit GitHub does not know has no pull request',
    async () => {
      const { gh } = await pair();
      const said: string[] = [];
      const io = { ...SILENT, log: (line: string) => said.push(line) };
      const env = {
        ...gh.env,
        GH_FAILS: '*commits*',
        GH_SAYS: 'gh: No commit found for SHA: c0ffee0 (HTTP 422)',
      };
      expect(await handoff(['--line', 'a.ts:1'], io, gh.repo, env)).toBe(0);
      const sha = (await gh.git(['rev-parse', 'feat/a'])).slice(0, 7);
      expect(said).toEqual([
        `Commit ${sha} feat: feat/a`,
        `No PR found for commit ${sha}.`,
      ]);
    },
    SLOW,
  );

  test(
    'keeps the words of stack open',
    async () => {
      const repo = await planned();
      await wrapGh(repo.root);
      const said: string[] = [];
      const io = { ...SILENT, error: (line: string) => said.push(line) };
      for (const call of ['list', 'create']) {
        const env = { ...repo.env, GH_FAILS: `pr ${call}*` };
        said.push(
          String(await stack(['open', 'shop', 'T1'], io, repo.repo, env)),
        );
      }
      expect(said).toEqual([
        'stack open: T1: gh pr list: boom',
        '1',
        'stack open: T1: gh pr create: boom',
        '1',
      ]);
    },
    SLOW,
  );

  test(
    'keeps the words of stack merge',
    async () => {
      expect(await errors('pr view*', mergeOn)).toStartWith(
        '1 stack merge: gh pr view 1 failed:\nboom\n',
      );
      expect(await errors('pr list*', mergeOn)).toStartWith(
        '1 stack merge: gh pr list: boom\n',
      );
      expect(await errors('pr merge*', mergeOn)).toStartWith(
        '1 stack merge: gh pr merge 1 failed (required checks or reviews may be pending; run again once they pass):\nboom\nStopped at: merge #1',
      );
      expect(await errors('*PATCH*', mergeOn)).toStartWith(
        '1 stack merge: the stack list cannot be written into #1, and without it a run again would not find the stack, so this one goes no further:\ngh api -X: boom\nStopped at: merge #1',
      );
      expect(await errors('pr edit*', mergeOn)).toStartWith(
        '1 stack merge: the base of #2 cannot be set to main; nothing is pushed, the merges are local in ',
      );
    },
    SLOW,
  );

  test(
    'keeps the words of delete-branch and sweep',
    async () => {
      expect(await errors('api repos*', removeOn)).toBe(
        '1 stack delete-branch: gh api repos/{owner}/{repo}: no default branch (boom)',
      );
      expect(await errors('*DELETE*', removeOn)).toBe(
        '1 stack delete-branch: gh api -X: boom',
      );
      const swept = await errors('pr list*', async (gh, io, env) =>
        sweep([], io, gh.repo, env),
      );
      expect(swept).toBe(
        '0 sweep: no PR list (boom): only idle worktrees are judged',
      );
    },
    SLOW,
  );
});

interface Pair {
  readonly gh: FakeGithub;
  readonly worktree: string;
  /** The values of `GH_REPO` over all calls. */
  readonly repos: () => Promise<Set<string>>;
}
