import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pinnedBranch } from './check/branch.ts';
import { exec } from './check/shared.ts';
import type { PlanTask } from './plan.ts';
import { planStack, prBody, prTitle, stack } from './stack.ts';
import { parseDeleteArgs } from './stack/delete-branch.ts';
import { fakeGithub } from './stack/fake-github.ts';
import type { FakeGithub } from './stack/fake-github.ts';
import { tempRepo } from './stack/test-repo.ts';
import type { TempRepo } from './stack/test-repo.ts';
import { addWorktree } from './worktree.ts';

const SPEC = [
  '---',
  'type: spec',
  'title: "Shop"',
  '---',
  '',
  '# Shop',
  '',
  '- AC-1: A product can be put in the cart.',
  '- AC-2: The cart shows the total.',
  '- AC-3: The shop lists its products.',
  '',
].join('\n');

const PLAN = `tasks:
  - id: T1
    goal: Products go into the cart
    files: [src/cart.ts]
    interface: "add(cart: Cart, product: Product): Cart"
    covers: [AC-1]
  - id: T2
    goal: The cart sums its products
    files: [src/total.ts, src/cart.ts]
    depends_on: [T1]
    interface: "total(cart: Cart): number"
    covers: [AC-2]
  - id: T3
    goal: The shop lists products
    files: [src/list.ts]
    interface: "list(): Product[]"
    covers: [AC-3]
  - id: T4
    goal: The cart page
    files: [src/page.ts]
    depends_on: [T1, T2]
    interface: "page(cart: Cart): string"
    covers: [AC-2]
`;

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function shop(plan = PLAN): Promise<TempRepo> {
  const repo = await tempRepo('lf-stack-');
  made.push(repo.root);
  await mkdir(join(repo.repo, 'docs', 'specs'), { recursive: true });
  await writeFile(join(repo.repo, 'docs', 'specs', 'shop.md'), SPEC);
  await writeFile(join(repo.repo, 'docs', 'specs', 'shop.plan.yaml'), plan);
  return repo;
}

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

async function commitIn(
  repo: TempRepo,
  worktree: string,
  file: string,
): Promise<void> {
  await writeFile(join(worktree, file), `${file}\n`);
  await repo.git(['add', file], worktree);
  await repo.git(['commit', '--quiet', '-m', `feat: ${file}`], worktree);
}

async function creates(repo: TempRepo): Promise<string[][]> {
  return (await repo.ghCalls()).filter((call) => call[1] === 'create');
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe('stack init', () => {
  test('creates branches and pinned worktrees: independent tasks are siblings, dependent ones stacked', async () => {
    const repo = await shop();
    const { io, out, err } = capture();
    const code = await stack(
      ['init', 'shop', '--issue', '12'],
      io,
      repo.repo,
      repo.env,
    );
    expect(err).toEqual([]);
    expect(code).toBe(0);
    const trees = join(repo.root, 'app.worktrees');
    expect(out).toEqual([
      `T1  feat/12-shop-t1  → main (sibling)  ${trees}/shop-t1`,
      `T3  feat/12-shop-t3  → main (sibling)  ${trees}/shop-t3`,
      `T2  feat/12-shop-t2  → feat/12-shop-t1 (stacked)  ${trees}/shop-t2`,
      `T4  feat/12-shop-t4  → feat/12-shop-t2 (stacked)  ${trees}/shop-t4`,
    ]);
    for (const id of ['t1', 't2', 't3', 't4']) {
      const path = join(trees, `shop-${id}`);
      expect(await repo.git(['branch', '--show-current'], path)).toBe(
        `feat/12-shop-${id}`,
      );
      expect(await pinnedBranch(path, repo.env)).toBe(`feat/12-shop-${id}`);
    }
    const record = JSON.parse(
      await readFile(
        join(repo.repo, '.git', 'loopfactory', 'stacks', 'shop.json'),
        'utf8',
      ),
    ) as { plan: string; tasks: { id: string; base: string }[] };
    expect(record.plan).toBe('docs/specs/shop.plan.yaml');
    expect(record.tasks.map((task) => `${task.id}:${task.base}`)).toEqual([
      'T1:main',
      'T3:main',
      'T2:feat/12-shop-t1',
      'T4:feat/12-shop-t2',
    ]);
    expect(await repo.git(['status', '--porcelain'])).toBe('?? docs/');
  });

  test('a stacked branch starts at its parent and a second init refuses', async () => {
    const repo = await shop();
    const { io, err } = capture();
    await stack(['init', 'shop'], io, repo.repo, repo.env);
    expect(await repo.git(['rev-parse', 'feat/shop-t2'])).toBe(
      await repo.git(['rev-parse', 'feat/shop-t1']),
    );
    expect(await stack(['init', 'shop'], io, repo.repo, repo.env)).toBe(1);
    expect(err.at(-1)).toContain('already initialised');
  });

  test('refuses a task with two unrelated dependencies before creating anything', async () => {
    const repo = await shop(
      PLAN.replace('depends_on: [T1, T2]', 'depends_on: [T2, T3]'),
    );
    const { io, err } = capture();
    expect(await stack(['init', 'shop'], io, repo.repo, repo.env)).toBe(1);
    expect(err).toEqual([
      'stack init: T4 depends on T2 and T3, but none of them depends on all the others: a stacked PR has one base',
    ]);
    expect(await repo.git(['branch', '--list', 'feat/*'])).toBe('');
    expect(await exists(join(repo.root, 'app.worktrees'))).toBe(false);
  });

  test('refuses a plan that fails plan check, and a branch that is taken', async () => {
    const broken = await shop(PLAN.replace('covers: [AC-3]', 'covers: []'));
    const first = capture();
    expect(
      await stack(['init', 'shop'], first.io, broken.repo, broken.env),
    ).toBe(1);
    expect(first.err).toEqual(['stack init: AC-3 is covered by no task']);

    const taken = await shop();
    await taken.git(['branch', 'feat/shop-t3']);
    const second = capture();
    expect(
      await stack(['init', 'shop'], second.io, taken.repo, taken.env),
    ).toBe(1);
    expect(second.err).toEqual([
      'stack init: branch feat/shop-t3 exists already',
    ]);
    expect(await taken.git(['branch', '--list', 'feat/shop-t1'])).toBe('');
  });

  test('refuses a branch that collides with an existing one as a folder, before creating anything', async () => {
    const repo = await shop();
    await repo.git(['branch', 'feat/shop-t2/x']);
    const { io, err } = capture();
    expect(await stack(['init', 'shop'], io, repo.repo, repo.env)).toBe(1);
    expect(err).toEqual([
      'stack init: branch feat/shop-t2 collides with branch feat/shop-t2/x',
    ]);
    expect(await repo.git(['branch', '--list', 'feat/shop-t1'])).toBe('');
    expect(await exists(join(repo.root, 'app.worktrees'))).toBe(false);
  });

  test('rolls back branches and worktrees when git fails half way', async () => {
    const repo = await shop();
    const { io, err } = capture();
    let calls = 0;
    const add: typeof addWorktree = async (request) => {
      calls += 1;
      return calls === 3 ? 'simulated failure' : addWorktree(request);
    };
    expect(
      await stack(['init', 'shop'], io, repo.repo, repo.env, { add }),
    ).toBe(1);
    expect(err).toEqual([
      'stack init: T2: simulated failure',
      'stack init: rolled back; nothing of the stack is left',
    ]);
    expect(await repo.git(['branch', '--list', 'feat/*'])).toBe('');
    expect(await repo.git(['worktree', 'list', '--porcelain'])).not.toContain(
      'app.worktrees',
    );
    const again = capture();
    expect(await stack(['init', 'shop'], again.io, repo.repo, repo.env)).toBe(
      0,
    );
  });

  test('refuses a base that is not a branch name', async () => {
    const repo = await shop();
    const { io, err } = capture();
    expect(
      await stack(['init', 'shop', '--base', 'a..b'], io, repo.repo, repo.env),
    ).toBe(1);
    expect(err).toEqual(['stack init: --base a..b is not a branch name']);
  });

  test('usage errors exit 2', async () => {
    const repo = await shop();
    for (const args of [
      ['init'],
      ['init', 'shop', '--type', 'wip'],
      ['init', 'shop', '--issue', 'x'],
      ['init', 'shop', '--base', '--exec=x'],
      ['open', 'shop', 'T1', '--repo', '-R'],
      ['open', 'shop'],
      ['open', 'shop', 'T1', '--repo'],
      ['open', '../../x', 'T1'],
      ['open', 'shop', '../T1'],
      ['merge', 'shop'],
    ]) {
      const { io } = capture();
      expect(await stack(args, io, repo.repo, repo.env)).toBe(2);
    }
  });
});

describe('stack open', () => {
  test('opens draft PRs bottom-up at the first commit, with the plan entry as body', async () => {
    const repo = await shop();
    const trees = join(repo.root, 'app.worktrees');
    const { io, out, err } = capture();
    await stack(['init', 'shop', '--issue', '12'], io, repo.repo, repo.env);

    expect(await stack(['open', 'shop', 'T2'], io, repo.repo, repo.env)).toBe(
      1,
    );
    expect(err.at(-1)).toBe(
      'stack open: T2: open T1 first: this PR is stacked on it',
    );
    expect(await stack(['open', 'shop', 'T1'], io, repo.repo, repo.env)).toBe(
      1,
    );
    expect(err.at(-1)).toBe(
      'stack open: T1: no commit yet: the draft PR opens at the task’s first commit',
    );
    expect(await creates(repo)).toEqual([]);

    await commitIn(repo, join(trees, 'shop-t1'), 'cart.ts');
    expect(
      await stack(
        ['open', 'shop', 'T1', '--repo', 'example/app'],
        io,
        join(trees, 'shop-t1'),
        repo.env,
      ),
    ).toBe(0);
    await commitIn(repo, join(trees, 'shop-t2'), 'total.ts');
    expect(await stack(['open', 'shop', 'T2'], io, repo.repo, repo.env)).toBe(
      0,
    );
    expect(await stack(['open', 'shop', 'T2'], io, repo.repo, repo.env)).toBe(
      0,
    );
    expect(out.slice(-3)).toEqual([
      'stack open: T1 → https://github.com/example/app/pull/1 (draft, base main)',
      'stack open: T2 → https://github.com/example/app/pull/2 (draft, base feat/12-shop-t1)',
      'stack open: T2 already has https://github.com/example/app/pull/2',
    ]);

    const [first, second, ...rest] = await creates(repo);
    expect(rest).toEqual([]);
    expect(first).toEqual([
      'pr',
      'create',
      '--draft',
      '--base',
      'main',
      '--head',
      'feat/12-shop-t1',
      '--title',
      'feat: products go into the cart (shop T1)',
      '--body',
      expect.stringContaining(
        '- **Depends on:** none; a sibling PR against `main`',
      ),
      '--repo',
      'example/app',
    ]);
    expect(second?.slice(0, 9)).toEqual([
      'pr',
      'create',
      '--draft',
      '--base',
      'feat/12-shop-t1',
      '--head',
      'feat/12-shop-t2',
      '--title',
      'feat: the cart sums its products (shop T2)',
    ]);
    expect(second?.[10]).toContain(
      '- **Depends on:** T1; stacked on `feat/12-shop-t1` (https://github.com/example/app/pull/1)',
    );
    const remote = await repo.git(['ls-remote', '--heads', 'origin']);
    expect(remote).toContain('refs/heads/feat/12-shop-t1');
    expect(remote).toContain('refs/heads/feat/12-shop-t2');
  });

  test('records an open PR of the branch instead of opening a second one', async () => {
    const repo = await shop();
    const { io, out } = capture();
    await stack(['init', 'shop'], io, repo.repo, repo.env);
    await commitIn(
      repo,
      join(repo.root, 'app.worktrees', 'shop-t1'),
      'cart.ts',
    );
    const env = {
      ...repo.env,
      GH_STUB_OPEN_PR: 'https://github.com/example/app/pull/9',
    };
    expect(await stack(['open', 'shop', 'T1'], io, repo.repo, env)).toBe(0);
    expect(out.at(-1)).toBe(
      'stack open: T1 → https://github.com/example/app/pull/9 (draft, base main)',
    );
    expect(await creates(repo)).toEqual([]);
    expect(
      (await repo.ghCalls()).map((call) => call.slice(0, 4).join(' ')),
    ).toEqual(['pr list --head feat/shop-t1']);
  });

  test('an unknown stack or task fails', async () => {
    const repo = await shop();
    const { io, err } = capture();
    expect(await stack(['open', 'shop', 'T1'], io, repo.repo, repo.env)).toBe(
      1,
    );
    expect(err.at(-1)).toBe('stack open: no stack shop; run stack init first');
    await stack(['init', 'shop'], io, repo.repo, repo.env);
    expect(await stack(['open', 'shop', 'T9'], io, repo.repo, repo.env)).toBe(
      1,
    );
    expect(err.at(-1)).toBe('stack open: T9 is not in the stack shop');
  });
});

describe('titles, bodies and stack shape', () => {
  const task: PlanTask = {
    id: 'T3',
    goal: 'API keys rotate.',
    files: ['src/a.ts', 'src/b.ts'],
    dependsOn: [],
    interface: 'rotate(): void',
    covers: [],
  };

  test('the title is a Conventional Commit header of at most 100 characters', () => {
    expect(prTitle('fix', 'keys', task)).toBe('fix: API keys rotate (keys T3)');
    const long = prTitle('feat', 'keys', { ...task, goal: 'Word '.repeat(40) });
    expect(long).toHaveLength(100);
    expect(long).toEndWith('… (keys T3)');
  });

  test('the body carries goal, interface, files and coverage', () => {
    const body = prBody(
      'keys',
      'docs/specs/keys.plan.yaml',
      task,
      {
        id: 'T3',
        branch: 'feat/keys-t3',
        base: 'main',
        stacked: false,
        worktree: '/w',
        pr: undefined,
      },
      undefined,
    );
    expect(body).toContain(
      'Task T3 of `keys`, from the plan `docs/specs/keys.plan.yaml`.',
    );
    expect(body).toContain('- **Planned interface:** `rotate(): void`');
    expect(body).toContain('- **Files:** `src/a.ts`, `src/b.ts`');
    expect(body).toContain('- **Covers:** none');
  });

  test('a diamond stacks on the dependency that depends on the others', () => {
    const tasks: PlanTask[] = [
      { ...task, id: 'T1', files: ['a'] },
      { ...task, id: 'T2', files: ['b'], dependsOn: ['T1'] },
      { ...task, id: 'T3', files: ['c'], dependsOn: ['T1', 'T2'] },
    ];
    const entries = planStack(tasks, {
      slug: 's',
      root: '/r/app',
      issue: undefined,
      type: 'feat',
      base: 'develop',
    });
    expect(entries).toEqual([
      {
        id: 'T1',
        branch: 'feat/s-t1',
        base: 'develop',
        stacked: false,
        worktree: '/r/app.worktrees/s-t1',
        pr: undefined,
      },
      {
        id: 'T2',
        branch: 'feat/s-t2',
        base: 'feat/s-t1',
        stacked: true,
        worktree: '/r/app.worktrees/s-t2',
        pr: undefined,
      },
      {
        id: 'T3',
        branch: 'feat/s-t3',
        base: 'feat/s-t2',
        stacked: true,
        worktree: '/r/app.worktrees/s-t3',
        pr: undefined,
      },
    ]);
  });
});

describe('stack delete-branch', () => {
  /** `feat/a` with PR #1 on main and `feat/b` with PR #2 stacked on it, on a fake GitHub. */
  async function stackedPair(): Promise<FakeGithub> {
    const gh = await fakeGithub('lf-stack-delete-');
    made.push(gh.root);
    await gh.git(['branch', 'feat/a']);
    await gh.git(['branch', 'feat/b']);
    await gh.git(['push', '--quiet', 'origin', 'feat/a', 'feat/b']);
    const body = '## Summary\n\nx\n';
    await gh.addPr({
      title: 'a',
      body,
      baseRefName: 'main',
      headRefName: 'feat/a',
    });
    await gh.addPr({
      title: 'b',
      body,
      baseRefName: 'feat/a',
      headRefName: 'feat/b',
    });
    return gh;
  }

  async function onOrigin(gh: FakeGithub, branch: string): Promise<boolean> {
    return gh
      .git(
        ['rev-parse', '--verify', `refs/heads/${branch}`],
        join(gh.root, 'origin.git'),
      )
      .then(
        () => true,
        () => false,
      );
  }

  test('refuses a base with an open PR stacked on it until that PR is retargeted', async () => {
    const gh = await stackedPair();
    const refused = capture();
    expect(
      await stack(['delete-branch', 'feat/a'], refused.io, gh.repo, gh.env),
    ).toBe(1);
    expect(refused.err.join('\n')).toContain('refusing to delete feat/a');
    expect(refused.err.join('\n')).toContain(
      '#2 (feat/b): gh pr edit 2 --base main',
    );
    expect(await onOrigin(gh, 'feat/a')).toBe(true);
    expect((await gh.state()).prs.map((pr) => pr.state)).toEqual([
      'OPEN',
      'OPEN',
    ]);
    expect((await gh.calls()).some((call) => call.includes('DELETE'))).toBe(
      false,
    );

    await gh.update({ number: 2, pr: { baseRefName: 'main' } });
    const deleted = capture();
    expect(
      await stack(['delete-branch', 'feat/a'], deleted.io, gh.repo, gh.env),
    ).toBe(0);
    expect(deleted.out).toEqual([
      'stack delete-branch: deleted feat/a on GitHub',
    ]);
    expect(await onOrigin(gh, 'feat/a')).toBe(false);
    expect((await gh.state()).prs[1]?.state).toBe('OPEN');
  }, 30_000);

  test('a raw delete closes the stacked PR, as on GitHub: what the guard prevents', async () => {
    const gh = await stackedPair();
    const deleted = await exec(
      [
        'gh',
        'api',
        '-X',
        'DELETE',
        'repos/{owner}/{repo}/git/refs/heads/feat/a',
      ],
      { cwd: gh.repo, env: gh.env },
    );
    expect(deleted.code).toBe(0);
    expect(await onOrigin(gh, 'feat/a')).toBe(false);
    expect((await gh.state()).prs[1]?.state).toBe('CLOSED');
  }, 30_000);

  test('never deletes main, and refuses bad arguments or a branch GitHub lacks', async () => {
    const gh = await stackedPair();
    const main = capture();
    expect(
      await stack(['delete-branch', 'main'], main.io, gh.repo, gh.env),
    ).toBe(1);
    expect(main.err).toEqual(['stack delete-branch: main is never deleted']);
    const missing = capture();
    expect(
      await stack(['delete-branch', 'feat/gone'], missing.io, gh.repo, gh.env),
    ).toBe(1);
    expect(missing.err.join('\n')).toContain('Reference does not exist');
    expect(await onOrigin(gh, 'main')).toBe(true);
    const trunk = capture();
    await gh.update({ state: { defaultBranch: 'feat/b' } });
    expect(
      await stack(['delete-branch', 'feat/b'], trunk.io, gh.repo, gh.env),
    ).toBe(1);
    expect(trunk.err).toEqual(['stack delete-branch: feat/b is never deleted']);
    for (const name of ['a/../b', 'x.lock', 'a//b', 'a/.b'])
      expect(
        await stack(['delete-branch', name], capture().io, gh.repo, gh.env),
      ).toBe(2);
    expect(
      (await gh.calls()).some(
        (call) =>
          call.includes('DELETE') && !call.join(' ').includes('feat/gone'),
      ),
    ).toBe(false);
    expect(parseDeleteArgs(['..'])).toBeUndefined();
    expect(parseDeleteArgs(['.hidden'])).toBeUndefined();
    expect(parseDeleteArgs(['123'])).toBeUndefined();
    expect(parseDeleteArgs(['@{-1}'])).toBeUndefined();
    expect(parseDeleteArgs(['feat/a', '--repo', 'o/r'])).toEqual({
      branch: 'feat/a',
      repo: 'o/r',
    });
    expect(parseDeleteArgs(['--force'])).toBeUndefined();
    expect(parseDeleteArgs(['feat/a', '--repo'])).toBeUndefined();
    expect(parseDeleteArgs([])).toBeUndefined();
  }, 30_000);
});
