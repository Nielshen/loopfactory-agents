import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checksOf, parsePullRequest } from './host/pull-request.ts';
import { parseRestackArgs, restack } from './restack.ts';
import { parseMergeArgs, stackMerge } from './stack-merge.ts';
import { stack } from './stack.ts';
import { fakeGithub } from './stack/fake-github.ts';
import type { FakeGithub } from './stack/fake-github.ts';
import { coAuthor, parseWorktrees } from './stack/merge-git.ts';
import { pusherIn } from './stack/trust.ts';

const SPEC =
  '---\ntype: spec\ntitle: "Shop"\n---\n\n# Shop\n\n- AC-1: A product goes into the cart.\n- AC-2: The cart shows the total.\n';
const PLAN = `tasks:
  - id: T1
    goal: Products go into the cart
    files: [src/cart.ts]
    interface: "add(): void"
    covers: [AC-1]
  - id: T2
    goal: The cart sums its products
    files: [src/total.ts]
    depends_on: [T1]
    interface: "total(): number"
    covers: [AC-2]
`;
const BODY =
  '## Summary\n\nx\n\n## Findings\n\nNone.\n\n<!-- handoff:start -->\n## Handoff\n\nState: ready.\nFriction: none\n<!-- handoff:end -->\n';
const SLOW = 30_000;

function capture(): {
  io: { log: (l: string) => void; error: (l: string) => void };
  out: string[];
  err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { log: (l) => out.push(l), error: (l) => err.push(l) },
    out,
    err,
  };
}

/**
 * A two-task stack made by `stack init`, one commit per task pushed, and a
 * `git` on `PATH` that logs every call before it runs the real one.
 */
async function twoTasks(): Promise<Fixture> {
  const gh = await fakeGithub('lf-stack-merge-');
  const realGit = Bun.which('git') ?? '/usr/bin/git';
  const gitLog = join(gh.root, 'git-calls');
  await writeFile(
    join(gh.root, 'bin', 'git'),
    `#!/bin/sh\necho "$*" >> "${gitLog}"\nexec "${realGit}" "$@"\n`,
  );
  await chmod(join(gh.root, 'bin', 'git'), 0o755);
  await mkdir(join(gh.repo, 'docs', 'specs'), { recursive: true });
  await writeFile(join(gh.repo, 'docs', 'specs', 'shop.md'), SPEC);
  await writeFile(join(gh.repo, 'docs', 'specs', 'shop.plan.yaml'), PLAN);
  await gh.git(['add', '.']);
  await gh.git(['commit', '--quiet', '-m', 'docs: plan']);
  await gh.git(['push', '--quiet', 'origin', 'main']);
  expect(await stack(['init', 'shop'], capture().io, gh.repo, gh.env)).toBe(0);
  const t1 = `${gh.repo}.worktrees/shop-t1`;
  const t2 = `${gh.repo}.worktrees/shop-t2`;
  await commit(gh, t1, 'src/cart.ts', 'export const cart = 1;\n');
  await gh.git(['merge', '--quiet', 'feat/shop-t1'], t2);
  await commit(gh, t2, 'src/total.ts', 'export const total = 2;\n');
  await gh.git(['push', '--quiet', 'origin', 'feat/shop-t1'], t1);
  await gh.git(['push', '--quiet', 'origin', 'feat/shop-t2'], t2);
  return { gh, t1, t2, gitCalls: async () => readFile(gitLog, 'utf8') };
}

/** `twoTasks` with PR #1 (bottom) and PR #2 stacked on it. */
async function stacked(): Promise<Fixture> {
  const fixture = await twoTasks();
  await fixture.gh.addPr({
    title: 'feat: cart',
    body: `${BODY}Part of #9\n`,
    baseRefName: 'main',
    headRefName: 'feat/shop-t1',
  });
  await fixture.gh.addPr({
    title: 'feat: total',
    body: `${BODY}Closes #9\n`,
    baseRefName: 'feat/shop-t1',
    headRefName: 'feat/shop-t2',
  });
  return fixture;
}

async function commit(
  gh: FakeGithub,
  dir: string,
  file: string,
  text: string,
): Promise<void> {
  await mkdir(join(dir, 'src'), { recursive: true });
  await writeFile(join(dir, file), text);
  await gh.git(['add', '.'], dir);
  await gh.git(['commit', '--quiet', '-m', `feat: ${file}`], dir);
}

describe('arguments and helpers', () => {
  test('parse the verbs and the gh view', () => {
    expect(parseRestackArgs(['shop', '--push'])).toEqual({
      targets: ['shop'],
      push: true,
    });
    expect(parseRestackArgs(['a', 'a'])).toBeUndefined();
    expect(parseRestackArgs(['--force'])).toBeUndefined();
    expect(parseMergeArgs(['#12', '--dry-run'])).toEqual({
      pr: 12,
      dryRun: true,
      repo: undefined,
    });
    expect(parseMergeArgs([])).toBeUndefined();
    const view = parsePullRequest({
      number: 3,
      state: 'MERGED',
      mergeCommit: { oid: 'abc' },
      statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
    });
    expect(view?.mergeCommit).toBe('abc');
    expect(view?.checkCount).toBe(1);
    const push = (after: string, id: number, type = 'push') => ({
      activity_type: type,
      after,
      actor: { id, login: `user${id}` },
    });
    expect(
      pusherIn([push('b', 1), push('a', 2, 'pr_merge'), push('a', 3)], 'a'),
    ).toEqual({ id: 3, login: 'user3' });
    expect(
      pusherIn(
        [{ activity_type: 'push', after: 'a', actor: { login: 'x' } }],
        'a',
      ),
    ).toBeUndefined();
    expect(pusherIn([push('b', 1)], 'a')).toBeUndefined();
    expect(pusherIn('oops', 'a')).toBeUndefined();
    expect(view?.checks).toBe('success');
    expect(checksOf([])).toBe('success');
    expect(checksOf([{ status: 'IN_PROGRESS', conclusion: '' }])).toBe(
      'pending',
    );
    expect(checksOf([{ state: 'PENDING' }])).toBe('pending');
    expect(
      checksOf([
        { status: 'COMPLETED', conclusion: 'SKIPPED' },
        { status: 'COMPLETED', conclusion: 'FAILURE' },
      ]),
    ).toBe('failure');
    expect(checksOf([{ state: 'ERROR' }])).toBe('failure');
    expect(
      parseWorktrees(
        'worktree /r\nHEAD 1\nbranch refs/heads/main\n\nworktree /w\nHEAD 2\ndetached\n',
      ),
    ).toEqual(new Map([['main', '/r']]));
    const agent = { name: 'bot', email: 'bot@example.invalid' };
    expect(coAuthor(agent, 'Ann', 'ann@example.invalid')).toBe(
      'Co-Authored-By: Ann <ann@example.invalid>',
    );
    expect(coAuthor(agent, 'bot', 'x@example.invalid')).toBeUndefined();
  });
});

describe('stack restack', () => {
  test(
    'carries a fix in the lower task up by merge, never rebase or force',
    async () => {
      const { gh, t1, t2, gitCalls } = await twoTasks();
      await commit(gh, t1, 'src/fix.ts', 'export const fix = 3;\n');
      const dry = capture();
      expect(await restack(['shop'], dry.io, gh.repo, gh.env)).toBe(0);
      expect(dry.out).toContain('feat/shop-t2: merged feat/shop-t1');
      expect(dry.out).toContain('git push origin feat/shop-t1');
      expect(await Bun.file(join(t2, 'src', 'fix.ts')).exists()).toBe(true);
      const pushed = capture();
      expect(
        await restack(
          ['feat/shop-t1', 'feat/shop-t2', '--push'],
          pushed.io,
          gh.repo,
          gh.env,
        ),
      ).toBe(0);
      expect(pushed.out).toContain(
        'feat/shop-t2: up to date with feat/shop-t1',
      );
      expect(pushed.out).toContain('feat/shop-t2: pushed to origin');
      const calls = await gitCalls();
      expect(calls).not.toMatch(/\brebase\b|--force|\bswitch\b|\bcheckout\b/);
    },
    SLOW,
  );

  test(
    'stops at a conflict with the merge left in progress',
    async () => {
      const { gh, t1, t2 } = await twoTasks();
      await commit(gh, t1, 'src/total.ts', 'export const total = 9;\n');
      const run = capture();
      expect(await restack(['shop'], run.io, gh.repo, gh.env)).toBe(1);
      expect(run.err.join('\n')).toContain('conflicts in');
      expect(run.err.join('\n')).toContain('src/total.ts');
      expect(
        await gh.git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], t2),
      ).not.toBe('');
    },
    SLOW,
  );
});

describe('stack merge', () => {
  test(
    'lands a two-task stack bottom-up and restacks the top by merge',
    async () => {
      const { gh, gitCalls } = await twoTasks();
      await gh.addPr({
        title: 'feat: cart',
        body: `${BODY}Part of #9\n`,
        baseRefName: 'main',
        headRefName: 'feat/shop-t1',
      });
      await gh.addPr({
        title: 'feat: total',
        body: `${BODY}Closes #9\n`,
        baseRefName: 'feat/shop-t1',
        headRefName: 'feat/shop-t2',
      });
      const dry = capture();
      expect(
        await stackMerge(['2', '--dry-run'], dry.io, gh.repo, gh.env),
      ).toBe(0);
      expect(dry.out.join('\n')).toContain('1. merge #1');
      expect(dry.out.join('\n')).toContain('2. restack #2');
      expect(dry.out.join('\n')).toContain('3. merge #2');
      expect((await gh.state()).prs.every((pr) => pr.state === 'OPEN')).toBe(
        true,
      );

      const run = capture();
      const code = await stackMerge(['2'], run.io, gh.repo, gh.env, {
        sleep: async () => Promise.resolve(),
      });
      expect(run.err).toEqual([]);
      expect(code).toBe(0);
      const prs = (await gh.state()).prs;
      expect(prs.map((pr) => pr.state)).toEqual(['MERGED', 'MERGED']);
      expect(prs[1]?.baseRefName).toBe('main');
      await gh.git(['fetch', '--quiet', 'origin']);
      const tree = await gh.git([
        'ls-tree',
        '-r',
        '--name-only',
        'origin/main',
      ]);
      expect(tree).toContain('src/cart.ts');
      expect(tree).toContain('src/total.ts');
      expect(run.out.join('\n')).toContain('the stack is fully merged');
      const ghCalls = await gh.calls();
      expect(ghCalls.flat()).not.toContain('--force');
      expect(
        ghCalls.filter((call) => call[1] === 'merge').map((call) => call[2]),
      ).toEqual(['1', '2']);
      expect(await gitCalls()).not.toMatch(
        /\brebase\b|--force|\bswitch\b|\bcheckout\b/,
      );
    },
    SLOW,
  );

  test(
    'refuses a draft or a body that fails the PR-body rules before anything changes',
    async () => {
      const { gh } = await twoTasks();
      await gh.addPr({
        title: 'feat: cart',
        body: '## Summary\n\nx\n',
        baseRefName: 'main',
        headRefName: 'feat/shop-t1',
      });
      const run = capture();
      expect(await stackMerge(['1'], run.io, gh.repo, gh.env)).toBe(1);
      expect(run.err.join('\n')).toContain('fails handoff --check');
      expect((await gh.calls()).some((call) => call[1] === 'merge')).toBe(
        false,
      );
    },
    SLOW,
  );

  test(
    'a merge that times out after GitHub merged it reads the state and goes on',
    async () => {
      const { gh } = await twoTasks();
      await gh.addPr({
        title: 'feat: cart',
        body: `${BODY}Closes #9\n`,
        baseRefName: 'main',
        headRefName: 'feat/shop-t1',
      });
      await gh.update({ number: 1, state: { mergeHangsMs: 20_000 } });
      const run = capture();
      expect(
        await stackMerge(['1'], run.io, gh.repo, gh.env, {
          sleep: async () => Promise.resolve(),
          mergeTimeoutMs: 1500,
        }),
      ).toBe(0);
      expect(run.out.join('\n')).toContain('merged #1');
      expect((await gh.state()).prs[0]?.state).toBe('MERGED');
    },
    SLOW,
  );

  test(
    'a merge that times out before GitHub merged it stops and says so',
    async () => {
      const { gh } = await twoTasks();
      await gh.addPr({
        title: 'feat: cart',
        body: `${BODY}Closes #9\n`,
        baseRefName: 'main',
        headRefName: 'feat/shop-t1',
      });
      await gh.update({
        number: 1,
        state: { mergeHangsMs: 20_000, mergeHangsBefore: true },
      });
      const run = capture();
      expect(
        await stackMerge(['1'], run.io, gh.repo, gh.env, {
          sleep: async () => Promise.resolve(),
          mergeTimeoutMs: 1500,
        }),
      ).toBe(1);
      expect(run.err.join('\n')).toContain('gh pr merge 1 timed out');
      expect(run.err.join('\n')).not.toContain('required checks');
    },
    SLOW,
  );

  test(
    'stops on red checks or a state that is not clean, before the merge',
    async () => {
      for (const [pr, expected] of [
        [
          { checks: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] },
          'a check of #1 failed',
        ],
        [{ mergeStateStatus: 'BLOCKED' }, 'GitHub blocks merging #1'],
        [{ mergeStateStatus: 'UNSTABLE' }, '#1 is UNSTABLE, not clean'],
      ] as const) {
        const { gh } = await twoTasks();
        await gh.addPr({
          title: 'feat: cart',
          body: `${BODY}Closes #9\n`,
          baseRefName: 'main',
          headRefName: 'feat/shop-t1',
          ...pr,
        });
        const run = capture();
        expect(
          await stackMerge(['1'], run.io, gh.repo, gh.env, {
            sleep: async () => Promise.resolve(),
          }),
        ).toBe(1);
        expect(run.err.join('\n')).toContain(expected);
        expect((await gh.calls()).some((call) => call[1] === 'merge')).toBe(
          false,
        );
      }
    },
    3 * SLOW,
  );

  test(
    'refuses a fork, a closed parent and unpushed commits up front',
    async () => {
      const fork = await stacked();
      await fork.gh.update({ number: 2, pr: { isCrossRepository: true } });
      const forked = capture();
      expect(
        await stackMerge(['2'], forked.io, fork.gh.repo, fork.gh.env),
      ).toBe(1);
      expect(forked.err.join('\n')).toContain('#2 comes from a fork');

      const closed = await stacked();
      await closed.gh.update({ number: 1, pr: { state: 'CLOSED' } });
      const orphan = capture();
      expect(
        await stackMerge(['2'], orphan.io, closed.gh.repo, closed.gh.env),
      ).toBe(1);
      expect(orphan.err.join('\n')).toContain('is not in the bottom chain');

      const local = await stacked();
      await commit(
        local.gh,
        local.t2,
        'src/secret.ts',
        'export const s = 1;\n',
      );
      const unpushed = capture();
      expect(
        await stackMerge(['2'], unpushed.io, local.gh.repo, local.gh.env),
      ).toBe(1);
      expect(unpushed.err.join('\n')).toContain(
        'has commits that are not on GitHub',
      );
      for (const fixture of [fork, closed, local])
        expect(
          (await fixture.gh.calls()).some((call) => call[1] === 'merge'),
        ).toBe(false);
    },
    3 * SLOW,
  );

  test(
    'stops before a push when -s ours would drop work the squash holds',
    async () => {
      const { gh, t2 } = await stacked();
      await gh.update({
        state: {
          squashExtra: { file: 'src/edited.ts', text: 'export const e = 1;\n' },
        },
      });
      const pushedBefore = await gh.git(
        ['rev-parse', 'feat/shop-t2'],
        join(gh.root, 'origin.git'),
      );
      const run = capture();
      expect(
        await stackMerge(['2'], run.io, gh.repo, gh.env, {
          sleep: async () => Promise.resolve(),
        }),
      ).toBe(1);
      const text = run.err.join('\n');
      expect(text).toContain("files that are not #2's own");
      expect(text).toContain('src/edited.ts');
      expect(text).toContain('Merged: #1.');
      expect(
        await gh.git(
          ['rev-parse', 'feat/shop-t2'],
          join(gh.root, 'origin.git'),
        ),
      ).toBe(pushedBefore);
      expect(await gh.git(['status', '--porcelain'], t2)).toBe('');
    },
    SLOW,
  );

  test(
    'a run again after a stop picks up where it stopped',
    async () => {
      const { gh } = await stacked();
      await gh.update({
        number: 2,
        pr: { checks: [{ status: 'COMPLETED', conclusion: 'FAILURE' }] },
      });
      const first = capture();
      const sleep = async (): Promise<void> => Promise.resolve();
      expect(
        await stackMerge(['2'], first.io, gh.repo, gh.env, { sleep }),
      ).toBe(1);
      expect(first.err.join('\n')).toContain('a check of #2 failed');
      expect(first.err.join('\n')).toContain('Merged: #1.');
      expect(first.err.join('\n')).toContain('Restacked: #2.');
      await gh.update({
        number: 2,
        pr: { checks: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }] },
      });
      const second = capture();
      expect(
        await stackMerge(['2'], second.io, gh.repo, gh.env, { sleep }),
      ).toBe(0);
      expect((await gh.state()).prs.map((pr) => pr.state)).toEqual([
        'MERGED',
        'MERGED',
      ]);
      expect(
        (await gh.calls())
          .filter((call) => call[1] === 'merge')
          .map((call) => call[2]),
      ).toEqual(['1', '2']);
    },
    SLOW,
  );
});

describe('stack merge checks the merge result when main moved', () => {
  /** At most one line of TypeScript in src/: a stand-in for a size limit two PRs can break together. */
  const CHECK = 'test "$(cat src/*.ts | wc -l)" -le 1\n';
  const sleep = async (): Promise<void> => Promise.resolve();

  /** `twoTasks` with only the bottom PR #1, and `files` landed on main by another PR since its base. */
  async function movedMain(
    files: Readonly<Record<string, string>>,
  ): Promise<FakeGithub> {
    const { gh } = await twoTasks();
    await gh.addPr({
      title: 'feat: cart',
      body: `${BODY}Closes #9\n`,
      baseRefName: 'main',
      headRefName: 'feat/shop-t1',
    });
    if (Object.keys(files).length === 0) return gh;
    for (const [file, text] of Object.entries(files)) {
      await mkdir(join(gh.repo, file, '..'), { recursive: true });
      await writeFile(join(gh.repo, file), text);
    }
    await gh.git(['add', '.']);
    await gh.git(['commit', '--quiet', '-m', 'feat: another PR (#7)']);
    await gh.git(['push', '--quiet', 'origin', 'main']);
    return gh;
  }

  async function mergeOne(
    gh: FakeGithub,
    mergeCheck: readonly (readonly string[])[],
  ): Promise<{ code: number; out: string; err: string; merged: boolean }> {
    const run = capture();
    const code = await stackMerge(['1'], run.io, gh.repo, gh.env, {
      sleep,
      mergeCheck,
    });
    return {
      code,
      out: run.out.join('\n'),
      err: run.err.join('\n'),
      merged: (await gh.calls()).some((call) => call[1] === 'merge'),
    };
  }

  test(
    'a merge result that fails check stops before the merge, and its temp worktree is gone',
    async () => {
      const gh = await movedMain({
        'check.sh': CHECK,
        'src/other.ts': 'export const other = 1;\n',
      });
      const result = await mergeOne(gh, [['sh', 'check.sh']]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('sh check.sh fails on #1 merged into main');
      expect(result.err).toContain('though the PR alone passed');
      expect(result.merged).toBe(false);
      expect((await gh.state()).prs[0]?.state).toBe('OPEN');
      expect(await gh.git(['worktree', 'list'])).not.toContain(
        'loopfactory-merge-check',
      );
    },
    SLOW,
  );

  test(
    'a conflict with the new main stops before the merge',
    async () => {
      const gh = await movedMain({ 'src/cart.ts': 'export const cart = 7;\n' });
      const result = await mergeOne(gh, [['true']]);
      expect(result.code).toBe(1);
      expect(result.err).toContain('#1 conflicts with main');
      expect(result.merged).toBe(false);
    },
    SLOW,
  );

  test(
    'what changes on GitHub during the check stops before the merge',
    async () => {
      for (const [change, said] of [
        [{ baseRefName: 'feat/other' }, 'the base of #1 is feat/other'],
        [{ checks: [{ state: 'FAILURE' }] }, 'a check of #1 failed'],
        [{ isDraft: true }, '#1 is a draft'],
        [{ state: 'CLOSED' }, '#1 is CLOSED, not open'],
      ] as const) {
        const gh = await movedMain({ 'docs/note.md': '# A note\n' });
        const file = JSON.stringify(join(gh.root, 'gh-state.json'));
        const script = `const state = await Bun.file(${file}).json(); Object.assign(state.prs[0], ${JSON.stringify(change)}); await Bun.write(${file}, JSON.stringify(state));`;
        const result = await mergeOne(gh, [[process.execPath, '-e', script]]);
        expect(result.err).toContain(said);
        expect(result.merged).toBe(false);
      }
    },
    2 * SLOW,
  );

  test(
    'a passing merge result merges; with main unmoved no check runs',
    async () => {
      const moved = await movedMain({
        'check.sh': CHECK,
        'docs/note.md': '# A note\n',
      });
      const passed = await mergeOne(moved, [['sh', 'check.sh']]);
      expect(passed.err).toBe('');
      expect(passed.code).toBe(0);
      expect(passed.out).toContain('main moved past the base of #1');
      expect(passed.merged).toBe(true);

      // `false` would stop the run: it must not run when main has not moved.
      const unmoved = await mergeOne(await movedMain({}), [['false']]);
      expect(unmoved.err).toBe('');
      expect(unmoved.code).toBe(0);
      expect(unmoved.out).not.toContain('moved past');
      expect(unmoved.merged).toBe(true);
    },
    2 * SLOW,
  );
});

const MALLORY = { id: 666, login: 'mallory' };

describe('stack merge lands only trusted work', () => {
  /** `twoTasks` with only the bottom PR #1, changed by `pr`. */
  async function bottom(
    pr: Partial<Parameters<FakeGithub['addPr']>[0]>,
  ): Promise<FakeGithub> {
    const { gh } = await twoTasks();
    await gh.addPr({
      title: 'feat: cart',
      body: `${BODY}Closes #9\n`,
      baseRefName: 'main',
      headRefName: 'feat/shop-t1',
      ...pr,
    });
    return gh;
  }

  async function mergeBottom(
    gh: FakeGithub,
  ): Promise<{ code: number; err: string; merged: boolean }> {
    const run = capture();
    const code = await stackMerge(['1'], run.io, gh.repo, gh.env, {
      sleep: async () => Promise.resolve(),
    });
    return {
      code,
      err: run.err.join('\n'),
      merged: (await gh.calls()).some((call) => call[1] === 'merge'),
    };
  }

  test(
    'refuses a foreign author before anything changes, even in a dry run',
    async () => {
      const gh = await bottom({ author: MALLORY });
      const run = capture();
      expect(
        await stackMerge(['1', '--dry-run'], run.io, gh.repo, gh.env),
      ).toBe(1);
      expect(run.err.join('\n')).toContain(
        '#1 is by mallory, not the owner or a trusted account',
      );
      const result = await mergeBottom(gh);
      expect(result.code).toBe(1);
      expect(result.merged).toBe(false);
    },
    SLOW,
  );

  test(
    'refuses a head a foreign account pushed, and a head without checks',
    async () => {
      const pushed = await mergeBottom(await bottom({ pushedBy: MALLORY }));
      expect(pushed.code).toBe(1);
      expect(pushed.err).toContain('mallory pushed');
      expect(pushed.err).toContain('the head of #1');
      expect(pushed.merged).toBe(false);

      const unchecked = await mergeBottom(await bottom({ checks: [] }));
      expect(unchecked.code).toBe(1);
      expect(unchecked.err).toContain('no check ran on the head of #1');
      expect(unchecked.merged).toBe(false);
    },
    2 * SLOW,
  );

  test(
    'refuses an upper PR whose head a foreign account pushed, before anything is merged, restacked or run',
    async () => {
      const { gh, t2 } = await stacked();
      await gh.update({ number: 2, pr: { pushedBy: MALLORY } });
      const pushedBefore = await gh.git(
        ['rev-parse', 'feat/shop-t2'],
        join(gh.root, 'origin.git'),
      );
      const marker = join(gh.root, 'check-ran');
      const run = capture();
      expect(
        await stackMerge(['2'], run.io, gh.repo, gh.env, {
          sleep: async () => Promise.resolve(),
          mergeCheck: [['touch', marker]],
        }),
      ).toBe(1);
      expect(run.err.join('\n')).toContain('mallory pushed');
      expect(run.err.join('\n')).toContain('the head of #2');
      expect((await gh.calls()).some((call) => call[1] === 'merge')).toBe(
        false,
      );
      expect(
        await gh.git(
          ['rev-parse', 'feat/shop-t2'],
          join(gh.root, 'origin.git'),
        ),
      ).toBe(pushedBefore);
      expect(await gh.git(['status', '--porcelain'], t2)).toBe('');
      expect(await Bun.file(marker).exists()).toBe(false);
    },
    SLOW,
  );

  test(
    'with main moved, a head a foreign account pushed never runs the merge check',
    async () => {
      const gh = await bottom({ pushedBy: MALLORY });
      await writeFile(join(gh.repo, 'moved.md'), '# moved\n');
      await gh.git(['add', '.']);
      await gh.git(['commit', '--quiet', '-m', 'docs: moved (#7)']);
      await gh.git(['push', '--quiet', 'origin', 'main']);
      const marker = join(gh.root, 'check-ran');
      const run = capture();
      expect(
        await stackMerge(['1'], run.io, gh.repo, gh.env, {
          sleep: async () => Promise.resolve(),
          mergeCheck: [['touch', marker]],
        }),
      ).toBe(1);
      expect(run.err.join('\n')).toContain('mallory pushed');
      expect(await Bun.file(marker).exists()).toBe(false);
      expect((await gh.calls()).some((call) => call[1] === 'merge')).toBe(
        false,
      );
    },
    SLOW,
  );

  test(
    'a user ID in trustedAccounts merges like the owner; a login does not count',
    async () => {
      // A trusted user's login now names someone else: the ID decides.
      const impostor = await bottom({ author: { id: 4243, login: 'ann' } });
      await writeFile(
        join(impostor.repo, 'harness.config.ts'),
        'export default { trustedAccounts: [4242] };\n',
      );
      expect((await mergeBottom(impostor)).merged).toBe(false);

      const ann = { id: 4242, login: 'ann' };
      const gh = await bottom({ author: ann, pushedBy: ann });
      await writeFile(
        join(gh.repo, 'harness.config.ts'),
        'export default { trustedAccounts: [4242] };\n',
      );
      const result = await mergeBottom(gh);
      expect(result.err).toBe('');
      expect(result.code).toBe(0);
      expect(result.merged).toBe(true);
    },
    2 * SLOW,
  );
});

interface Fixture {
  readonly gh: FakeGithub;
  readonly t1: string;
  readonly t2: string;
  readonly gitCalls: () => Promise<string>;
}
