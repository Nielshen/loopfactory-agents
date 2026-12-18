import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Glob } from 'bun';
import { capture, fixtureRepo, removeFixtures } from '../quality/test-repo.ts';
import type { FixtureRepo } from '../quality/test-repo.ts';
import { cleanLeftovers } from './clean.ts';
import { classifyWorktree, findLeftovers } from './leftovers.ts';
import type {
  ClassifyOptions,
  Leftover,
  LeftoverOptions,
  WorktreeFacts,
} from './leftovers.ts';
import { HARNESS_TEMP_PREFIXES } from './temp-prefixes.ts';

/** Git fixtures, `lsof` and `find` take seconds; more under load. */
const SLOW = 90_000;
const HOUR = 3_600_000;
const NOW = 1000 * HOUR;
const REPO = join(import.meta.dir, '..', '..');
const CLASSIFY: ClassifyOptions = {
  now: NOW,
  leftoverHours: 2,
  defaultRef: 'origin/main',
  defaultBranch: 'main',
};
const MERGED: WorktreeFacts = {
  main: false,
  locked: false,
  inUse: false,
  dirty: false,
  hidden: false,
  submodules: false,
  lastActive: NOW - 5 * HOUR,
  branch: 'feat/a',
  ownCommits: true,
  absorbed: true,
  stranded: false,
  gone: false,
  ignored: [],
  touched: false,
};

describe('classifyWorktree', () => {
  test('own commits, all in the default branch, idle past the hours: safe', () => {
    expect(classifyWorktree(MERGED, CLASSIFY)).toEqual({
      candidate: true,
      safe: true,
      reason: 'merged into origin/main, idle 5 h',
    });
    expect(classifyWorktree({ ...MERGED, gone: true }, CLASSIFY)).toMatchObject(
      {
        safe: true,
        reason:
          'branch gone on the remote, its changes are in origin/main, idle 5 h',
      },
    );
  });

  test('dirty, locked, in use, main or modified in the last hour: kept', () => {
    for (const [facts, reason] of [
      [{ ...MERGED, dirty: true }, 'uncommitted changes'],
      [
        { ...MERGED, hidden: true },
        'files hidden from git status (skip-worktree or assume-unchanged)',
      ],
      [{ ...MERGED, locked: true }, 'locked'],
      [{ ...MERGED, inUse: true }, 'in use'],
      [{ ...MERGED, main: true }, 'main checkout'],
      [
        { ...MERGED, lastActive: NOW - 30 * 60_000 },
        'modified in the last hour',
      ],
      [{ ...MERGED, touched: true }, 'modified in the last hour'],
    ] as const)
      expect(classifyWorktree(facts, CLASSIFY)).toEqual({
        candidate: false,
        safe: false,
        reason,
      });
  });

  test('a leftoverHours of 0 still keeps the last hour', () => {
    expect(
      classifyWorktree(
        { ...MERGED, lastActive: NOW - 10 * 60_000 },
        { ...CLASSIFY, leftoverHours: 0 },
      ).safe,
    ).toBe(false);
  });

  test('a branch without commits of its own is never merged, pushed or not', () => {
    expect(
      classifyWorktree({ ...MERGED, ownCommits: false }, CLASSIFY),
    ).toEqual({
      candidate: false,
      safe: false,
      reason: 'no commits of its own',
    });
    expect(
      classifyWorktree({ ...MERGED, ownCommits: false, gone: true }, CLASSIFY)
        .safe,
    ).toBe(false);
    expect(classifyWorktree({ ...MERGED, branch: 'main' }, CLASSIFY).safe).toBe(
      false,
    );
  });

  test('listed, not safe: young, ignored files, a file changed in the window, or gone with commits not in main', () => {
    expect(
      classifyWorktree({ ...MERGED, lastActive: NOW - 90 * 60_000 }, CLASSIFY),
    ).toMatchObject({ candidate: true, safe: false });
    expect(
      classifyWorktree({ ...MERGED, ignored: ['.env'] }, CLASSIFY),
    ).toEqual({
      candidate: true,
      safe: false,
      reason: 'merged into origin/main, but holds ignored files: .env',
    });
    expect(
      classifyWorktree({ ...MERGED, touched: 'window' }, CLASSIFY),
    ).toEqual({
      candidate: true,
      safe: false,
      reason: 'merged into origin/main, but a file changed in the last 2 h',
    });
    expect(
      classifyWorktree({ ...MERGED, absorbed: false, gone: true }, CLASSIFY),
    ).toEqual({
      candidate: true,
      safe: false,
      reason: 'branch gone on the remote, but holds commits not in origin/main',
    });
  });

  test('a clean worktree idle a week is listed for review only', () => {
    expect(
      classifyWorktree(
        { ...MERGED, absorbed: false, lastActive: NOW - 8 * 24 * HOUR },
        CLASSIFY,
      ),
    ).toEqual({ candidate: true, safe: false, reason: 'clean, idle 8 days' });
  });
});

test('every temp dir the repo makes is under a known prefix, review-external kept apart', async () => {
  const site =
    /mkdtemp(?:Sync)?\(\s*(?:path\.)?join\(\s*(?:deps\.tmpRoot \?\? )?tmpdir\(\),\s*(['"`])([^'"`$]*)/g;
  const unknown: string[] = [];
  for (const dir of ['src', 'hooks', 'evals/lib'])
    for await (const path of new Glob('**/*.ts').scan(join(REPO, dir))) {
      const text = await Bun.file(join(REPO, dir, path)).text();
      if (join(dir, path) === 'src/machine/leftovers.test.ts') continue;
      const calls = text.match(/\bmkdtemp(?:Sync)?\(/g)?.length ?? 0;
      const known = [
        ...[...text.matchAll(site)].map((match) => match[2] ?? ''),
        ...[...text.matchAll(/mkdtemp\(join\(tmpdir\(\), testPrefix\(/g)].map(
          () => 'lf-test-',
        ),
      ];
      if (known.length !== calls)
        unknown.push(`${dir}/${path}: a mkdtemp without a literal prefix`);
      for (const prefix of known)
        if (
          !HARNESS_TEMP_PREFIXES.some((own) => prefix.startsWith(own)) &&
          !prefix.startsWith('loopfactory-review-')
        )
          unknown.push(`${dir}/${path}: ${prefix}`);
    }
  expect(unknown).toEqual([]);
  expect(
    HARNESS_TEMP_PREFIXES.some((own) => own.startsWith('loopfactory-review')),
  ).toBe(false);
});

describe('leftovers in a git repo', () => {
  let repo: FixtureRepo;
  let temp: string;
  let worktrees: string;
  let options: LeftoverOptions;
  const made: string[] = [];
  let busy: { kill: () => void } | undefined;
  /** A symlink to `temp`, as `os.tmpdir()` is on macOS (`/var` → `/private/var`). */
  let link = '';
  const tree = (name: string): string => join(worktrees, name);

  beforeAll(async () => {
    const old = new Date(Date.now() - 5 * HOUR);
    repo = await fixtureRepo('machine-repo-');
    repo.env.GIT_COMMITTER_DATE = old.toISOString();
    repo.env.GIT_AUTHOR_DATE = old.toISOString();
    await repo.commit('chore: an old base', { 'base.txt': 'base' });
    worktrees = `${repo.root}.worktrees`;
    made.push(worktrees);
    const remote = await realpath(
      await mkdtemp(join(tmpdir(), 'lf-test-machine-remote-')),
    );
    made.push(remote);
    await repo.git('init', '--quiet', '--bare', remote);
    await repo.git('remote', 'add', 'origin', remote);
    await repo.git('remote', 'add', 'upstream', remote);
    await repo.git('push', '--quiet', '-u', 'origin', 'main');
    await repo.git('fetch', '--quiet', 'upstream');
    await repo.git('remote', 'set-head', 'origin', 'main');
    const add = (name: string, start = 'origin/main'): Promise<string> =>
      repo.git(
        'worktree',
        'add',
        '--quiet',
        '-b',
        `feat/${name}`,
        tree(name),
        start,
      );
    const commit = async (name: string): Promise<void> => {
      await writeFile(join(tree(name), `${name}.txt`), name);
      await repo.git('-C', tree(name), 'add', '-A');
      await repo.git('-C', tree(name), 'commit', '--quiet', '-m', name);
      await repo.git(
        '-C',
        tree(name),
        'push',
        '--quiet',
        '-u',
        'origin',
        `feat/${name}`,
      );
    };
    for (const name of [
      'skipped',
      'submod',
      'strand',
      'untracked',
      'merged',
      'dirty',
      'recent',
      'touched',
      'squashed',
      'gone',
      'fresh',
      'pushed',
    ])
      await add(name);
    await repo.git('-C', tree('strand'), 'checkout', '--quiet', '--detach');
    await writeFile(
      join(tree('strand'), 'lost.txt'),
      'only in the HEAD reflog',
    );
    await repo.git('-C', tree('strand'), 'add', '-A');
    await repo.git('-C', tree('strand'), 'commit', '--quiet', '-m', 'lost');
    await repo.git('-C', tree('strand'), 'checkout', '--quiet', 'feat/strand');
    await repo.git(
      'worktree',
      'add',
      '--quiet',
      '--detach',
      tree('detached'),
      'origin/main',
    );
    await writeFile(join(tree('detached'), 'detached.txt'), 'on no branch');
    await repo.git('-C', tree('detached'), 'add', '-A');
    await repo.git(
      '-C',
      tree('detached'),
      'commit',
      '--quiet',
      '-m',
      'detached',
    );
    const base = (await repo.git('rev-parse', 'HEAD')).trim();
    await mkdir(join(tree('submod'), 'sub'));
    await repo.git(
      '-C',
      tree('submod'),
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${base},sub`,
    );
    await repo.git(
      'worktree',
      'add',
      '--quiet',
      '--track',
      '-b',
      'feat/fork',
      tree('fork'),
      'upstream/main',
    );
    for (const name of [
      'skipped',
      'submod',
      'strand',
      'untracked',
      'merged',
      'dirty',
      'recent',
      'touched',
      'squashed',
      'gone',
    ])
      await commit(name);
    await repo.git(
      '-C',
      tree('pushed'),
      'push',
      '--quiet',
      '-u',
      'origin',
      'feat/pushed',
    );
    for (const name of [
      'skipped',
      'submod',
      'strand',
      'untracked',
      'merged',
      'dirty',
      'recent',
      'touched',
    ])
      await repo.git('merge', '--quiet', '--no-ff', '-m', name, `feat/${name}`);
    await repo.git('merge', '--quiet', '--squash', 'feat/squashed');
    await repo.git('commit', '--quiet', '-m', 'squashed');
    await repo.git('push', '--quiet', 'origin', 'main');
    await repo.git(
      'push',
      '--quiet',
      'origin',
      '--delete',
      'feat/squashed',
      'feat/gone',
    );
    await repo.git('fetch', '--quiet', '--prune', 'origin');
    await repo.git('fetch', '--quiet', 'upstream');
    await mkdir(join(tree('merged'), 'node_modules'), { recursive: true });
    await writeFile(join(tree('merged'), 'node_modules', 'x.js'), 'x');
    await mkdir(join(tree('touched'), 'node_modules'), { recursive: true });
    await writeFile(join(tree('touched'), 'node_modules', 'y.js'), 'y');
    await writeFile(join(tree('dirty'), 'dirty.txt'), 'changed');
    await writeFile(join(tree('untracked'), 'precious.txt'), 'not in git');
    await repo.git(
      '-C',
      tree('skipped'),
      'update-index',
      '--skip-worktree',
      'skipped.txt',
    );
    await writeFile(join(tree('skipped'), 'skipped.txt'), 'a local edit');
    await mkdir(join(worktrees, 'stray', 'node_modules'), { recursive: true });
    temp = await realpath(
      await mkdtemp(join(tmpdir(), 'lf-test-machine-tmp-')),
    );
    made.push(temp);
    await mkdir(join(temp, 'lf-test-old-leak'));
    await writeFile(join(temp, 'lf-test-old-leak', 'data'), 'x'.repeat(1000));
    await mkdir(join(temp, 'lf-test-new-leak'));
    await mkdir(join(temp, 'other-tool'));
    await mkdir(join(temp, 'lf-test-nested', 'sub'), { recursive: true });
    await writeFile(join(temp, 'lf-test-nested', 'sub', 'f'), 'nested');
    await repo.git(
      'init',
      '--quiet',
      '--bare',
      join(temp, 'lf-test-bare', 'remote.git'),
    );
    await mkdir(join(temp, 'lf-test-busy'));
    await mkdir(join(temp, '.lf-trash-lf-test-half-0000'));
    await mkdir(join(temp, 'loopfactory-review-7-abc'));
    await writeFile(
      join(temp, 'loopfactory-review-7-abc', 'review.md'),
      'report',
    );
    await repo.git(
      'worktree',
      'add',
      '--quiet',
      '-b',
      'fix/x',
      join(temp, 'loopfactory-exec-fix'),
      'origin/main',
    );
    await writeFile(join(temp, 'loopfactory-exec-fix', 'README.md'), 'changed');
    await writeFile(join(temp, 'loopfactory-exec-fix', 'new.txt'), 'untracked');
    await repo.git(
      'clone',
      '--quiet',
      remote,
      join(temp, 'lf-test-clone', 'repo'),
    );
    await repo.git(
      'clone',
      '--quiet',
      remote,
      join(temp, 'loopfactory-agents'),
    );
    for (const dir of [repo.root, worktrees, temp]) await backdate(dir, old);
    const recentIndex = join(repo.root, '.git', 'worktrees', 'recent', 'index');
    await utimes(recentIndex, new Date(), new Date());
    const window = new Date(Date.now() - 90 * 60_000);
    await utimes(join(tree('touched'), 'node_modules', 'y.js'), window, window);
    await utimes(join(temp, 'lf-test-nested', 'sub', 'f'), window, window);
    const fresh = new Date();
    await utimes(join(temp, 'lf-test-new-leak'), fresh, fresh);
    busy = Bun.spawn(['sleep', '300'], { cwd: join(temp, 'lf-test-busy') });
    const links = await mkdtemp(join(tmpdir(), 'lf-test-machine-link-'));
    made.push(links);
    link = join(links, 'tmp');
    await symlink(temp, link);
    // Hides untracked and ignored files from a plain git status; at repo
    // level and globally, so neither may make a worktree look clean.
    await repo.git('config', 'status.showUntrackedFiles', 'no');
    const global = join(links, 'gitconfig');
    await writeFile(global, '[status]\n\tshowUntrackedFiles = no\n');
    repo.env.GIT_CONFIG_GLOBAL = global;
    options = {
      cwd: repo.root,
      env: repo.env,
      now: Date.now(),
      leftoverHours: 2,
      tmpDir: link,
      scratch: undefined,
      disposable: [],
    };
  }, SLOW);

  afterAll(async () => {
    busy?.kill();
    await removeFixtures();
    await Promise.all(
      made.map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  test(
    'safe: merged and squash-merged worktrees, an idle harness temp dir; nothing else',
    async () => {
      const found = await findLeftovers(options);
      const byPath = new Map(found.map((entry) => [entry.path, entry]));
      expect(
        found
          .filter((entry) => entry.safe)
          .map((entry) => entry.path)
          .toSorted(),
      ).toEqual(
        [
          tree('merged'),
          tree('squashed'),
          join(temp, 'lf-test-old-leak'),
        ].toSorted(),
      );
      expect(byPath.get(tree('gone'))).toMatchObject({
        safe: false,
        reason:
          'feat/gone: branch gone on the remote, but holds commits not in origin/main',
      });
      expect(byPath.get(tree('touched'))?.reason).toContain(
        'a file changed in the last 2 h',
      );
      for (const name of ['strand', 'detached'])
        expect(byPath.get(tree(name))).toMatchObject({
          safe: false,
          reason: expect.stringContaining('commits on no branch') as string,
        });
      expect(byPath.get(tree('submod'))).toMatchObject({
        safe: false,
        reason: expect.stringContaining('holds submodules') as string,
      });
      for (const name of [
        'skipped',
        'untracked',
        'dirty',
        'recent',
        'fresh',
        'pushed',
        'fork',
      ])
        expect(byPath.has(tree(name))).toBe(false);
      for (const [name, reason] of [
        ['lf-test-nested', 'a file changed in the last 2 h'],
        ['lf-test-bare', 'holds a git repo or worktree'],
        ['lf-test-busy', 'in use'],
        ['.lf-trash-lf-test-half-0000', 'stopped halfway'],
      ] as const) {
        expect(byPath.get(join(temp, name))?.safe).toBe(false);
        expect(byPath.get(join(temp, name))?.reason).toContain(reason);
      }
      expect(byPath.get(join(worktrees, 'stray'))).toMatchObject({
        kind: 'removed-worktree',
        safe: false,
      });
      expect(byPath.get(join(temp, 'loopfactory-exec-fix'))).toMatchObject({
        safe: false,
      });
      expect(byPath.get(join(temp, 'loopfactory-exec-fix'))?.reason).toContain(
        'holds the worktree',
      );
      expect(byPath.get(join(temp, 'lf-test-clone'))?.safe).toBe(false);
      expect(byPath.get(join(temp, 'lf-test-clone'))?.reason).toContain(
        'holds a git repo or worktree',
      );
      for (const name of [
        'lf-test-new-leak',
        'other-tool',
        'loopfactory-review-7-abc',
        'loopfactory-agents',
      ])
        expect(byPath.has(join(temp, name))).toBe(false);
    },
    SLOW,
  );

  test(
    '--clean never removes a dirty or recent worktree or a temp dir holding a repo, even when told it is safe',
    async () => {
      const forged: Leftover[] = [
        ...['skipped', 'dirty', 'recent', 'fresh'].map((name) =>
          forge('worktree', tree(name)),
        ),
        ...[
          'loopfactory-exec-fix',
          'lf-test-clone',
          'lf-test-nested',
          'lf-test-bare',
        ].map((name) => forge('temp-dir', join(temp, name))),
        forge('temp-dir', join(link, 'lf-test-busy')),
      ];
      const out = capture();
      const result = await cleanLeftovers(forged, options, out.io);
      expect(result.removed).toEqual([]);
      expect(result.kept.map((entry) => entry.path)).toEqual(
        forged.map((entry) => entry.path),
      );
      for (const path of [
        join(tree('dirty'), 'dirty.txt'),
        tree('recent'),
        tree('fresh'),
        join(temp, 'loopfactory-exec-fix', 'new.txt'),
        join(temp, 'lf-test-clone', 'repo', '.git'),
        join(temp, 'lf-test-nested', 'sub', 'f'),
        join(temp, 'lf-test-bare', 'remote.git', 'HEAD'),
        join(temp, 'lf-test-busy'),
      ])
        expect(await exists(path)).toBe(true);
      expect(await Bun.file(join(tree('skipped'), 'skipped.txt')).text()).toBe(
        'a local edit',
      );
    },
    SLOW,
  );

  test(
    '--clean removes the safe classes, prints each and the space freed',
    async () => {
      const found = await findLeftovers(options);
      const out = capture();
      const result = await cleanLeftovers(found, options, out.io);
      expect(result.failed).toEqual([]);
      expect(result.removed.map((entry) => entry.path).toSorted()).toEqual(
        [
          tree('merged'),
          tree('squashed'),
          join(temp, 'lf-test-old-leak'),
        ].toSorted(),
      );
      for (const gone of [
        tree('merged'),
        tree('squashed'),
        join(temp, 'lf-test-old-leak'),
      ])
        expect(await exists(gone)).toBe(false);
      for (const kept of [
        join(tree('dirty'), 'dirty.txt'),
        join(tree('untracked'), 'precious.txt'),
        tree('recent'),
        tree('touched'),
        tree('submod'),
        tree('strand'),
        tree('detached'),
        tree('gone'),
        tree('fresh'),
        tree('pushed'),
        tree('fork'),
        join(worktrees, 'stray'),
        join(temp, 'lf-test-new-leak'),
        join(temp, 'other-tool'),
        join(temp, 'loopfactory-review-7-abc', 'review.md'),
        join(temp, 'loopfactory-exec-fix', 'new.txt'),
        join(temp, 'loopfactory-agents', '.git'),
      ])
        expect(await exists(kept)).toBe(true);
      expect(
        await repo.git('rev-parse', '--verify', 'refs/heads/feat/merged'),
      ).not.toBe('');
      const text = out.out.join('\n');
      expect(text).toContain(`Removed ${tree('merged')}`);
      expect(text).toContain(`Removed ${join(temp, 'lf-test-old-leak')}`);
      expect(text).toMatch(/machine: freed \d+ MB/);
      const aside = (await readdir(temp)).filter((name) =>
        name.startsWith('.lf-trash-'),
      );
      expect(aside).toEqual(['.lf-trash-lf-test-half-0000']);
    },
    SLOW,
  );
});

function forge(kind: Leftover['kind'], path: string): Leftover {
  return { kind, path, reason: 'forged', safe: true, bytes: 1 };
}

async function backdate(dir: string, when: Date): Promise<void> {
  for (const name of await readdir(dir)) {
    const path = join(dir, name);
    const info = await lstat(path);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) await backdate(path, when);
    await utimes(path, when, when);
  }
  await utimes(dir, when, when);
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}
