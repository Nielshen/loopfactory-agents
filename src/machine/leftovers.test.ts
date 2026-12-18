import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capture, fixtureRepo, removeFixtures } from '../quality/test-repo.ts';
import type { FixtureRepo } from '../quality/test-repo.ts';
import {
  classifyWorktree,
  cleanLeftovers,
  findLeftovers,
} from './leftovers.ts';
import type {
  ClassifyOptions,
  Leftover,
  LeftoverOptions,
  WorktreeFacts,
} from './leftovers.ts';

/** Git fixtures and `lsof` take seconds; more under load. */
const SLOW = 60_000;
const HOUR = 3_600_000;
const NOW = 1_000 * HOUR;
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
  lastActive: NOW - 5 * HOUR,
  branch: 'feat/a',
  ancestor: true,
  pushed: true,
  gone: false,
  ignored: [],
};

describe('classifyWorktree', () => {
  test('a clean merged or gone worktree idle past the hours is safe', () => {
    expect(classifyWorktree(MERGED, CLASSIFY)).toEqual({
      candidate: true,
      safe: true,
      reason: 'merged into origin/main, idle 5 h',
    });
    expect(
      classifyWorktree({ ...MERGED, ancestor: false, gone: true }, CLASSIFY),
    ).toMatchObject({
      safe: true,
      reason: 'branch gone on the remote, idle 5 h',
    });
  });

  test('dirty, locked, in use, main or modified in the last hour: kept', () => {
    for (const [facts, reason] of [
      [{ ...MERGED, dirty: true }, 'uncommitted changes'],
      [{ ...MERGED, locked: true }, 'locked'],
      [{ ...MERGED, inUse: true }, 'in use'],
      [{ ...MERGED, main: true }, 'main checkout'],
      [
        { ...MERGED, lastActive: NOW - 30 * 60_000 },
        'modified in the last hour',
      ],
    ] as const)
      expect(classifyWorktree(facts, CLASSIFY)).toEqual({
        candidate: false,
        safe: false,
        reason,
      });
  });

  test('a recent leftoverHours of 0 still keeps the last hour', () => {
    expect(
      classifyWorktree(
        { ...MERGED, lastActive: NOW - 10 * 60_000 },
        { ...CLASSIFY, leftoverHours: 0 },
      ).safe,
    ).toBe(false);
  });

  test('merged but younger than the hours, or holding ignored files: listed, not safe', () => {
    expect(
      classifyWorktree({ ...MERGED, lastActive: NOW - 90 * 60_000 }, CLASSIFY),
    ).toMatchObject({ candidate: true, safe: false });
    expect(
      classifyWorktree({ ...MERGED, ignored: ['.env'] }, CLASSIFY),
    ).toMatchObject({
      candidate: true,
      safe: false,
      reason: 'merged into origin/main, but holds ignored files: .env',
    });
  });

  test('an unpushed branch at the default (a fresh worktree) is not merged', () => {
    expect(
      classifyWorktree({ ...MERGED, pushed: false }, CLASSIFY),
    ).toMatchObject({ candidate: false, reason: 'active' });
    expect(classifyWorktree({ ...MERGED, branch: 'main' }, CLASSIFY).safe).toBe(
      false,
    );
  });

  test('a clean worktree idle a week is listed for review only', () => {
    expect(
      classifyWorktree(
        { ...MERGED, ancestor: false, lastActive: NOW - 8 * 24 * HOUR },
        CLASSIFY,
      ),
    ).toEqual({ candidate: true, safe: false, reason: 'clean, idle 8 days' });
  });
});

describe('leftovers in a git repo', () => {
  let repo: FixtureRepo;
  let temp: string;
  let worktrees: string;
  let options: LeftoverOptions;
  const made: string[] = [];

  beforeAll(async () => {
    const old = new Date(Date.now() - 5 * HOUR);
    repo = await fixtureRepo('lf-machine-repo-');
    repo.env.GIT_COMMITTER_DATE = old.toISOString();
    repo.env.GIT_AUTHOR_DATE = old.toISOString();
    worktrees = `${repo.root}.worktrees`;
    made.push(worktrees);
    const remote = await realpath(
      await mkdtemp(join(tmpdir(), 'lf-machine-remote-')),
    );
    made.push(remote);
    await repo.git('init', '--quiet', '--bare', remote);
    await repo.git('remote', 'add', 'origin', remote);
    await repo.git('push', '--quiet', '-u', 'origin', 'main');
    await repo.git('remote', 'set-head', 'origin', 'main');
    for (const name of ['merged', 'dirty', 'recent', 'gone', 'fresh'])
      await repo.git(
        'worktree',
        'add',
        '--quiet',
        '-b',
        `feat/${name}`,
        join(worktrees, name),
        'origin/main',
      );
    for (const name of ['merged', 'dirty', 'recent', 'gone']) {
      const path = join(worktrees, name);
      await writeFile(join(path, `${name}.txt`), name);
      await repo.git('-C', path, 'add', '-A');
      await repo.git('-C', path, 'commit', '--quiet', '-m', name);
      await repo.git(
        '-C',
        path,
        'push',
        '--quiet',
        '-u',
        'origin',
        `feat/${name}`,
      );
    }
    for (const name of ['merged', 'dirty', 'recent'])
      await repo.git('merge', '--quiet', '--no-ff', '-m', name, `feat/${name}`);
    await repo.git('push', '--quiet', 'origin', 'main');
    await repo.git('push', '--quiet', 'origin', '--delete', 'feat/gone');
    await repo.git('fetch', '--quiet', '--prune', 'origin');
    await mkdir(join(worktrees, 'merged', 'node_modules'), { recursive: true });
    await writeFile(join(worktrees, 'merged', 'node_modules', 'x.js'), 'x');
    await writeFile(join(worktrees, 'dirty', 'dirty.txt'), 'changed');
    await mkdir(join(worktrees, 'stray', 'node_modules'), { recursive: true });
    temp = await realpath(await mkdtemp(join(tmpdir(), 'lf-machine-tmp-')));
    made.push(temp);
    await mkdir(join(temp, 'lf-old-leak'));
    await writeFile(join(temp, 'lf-old-leak', 'data'), 'x'.repeat(1000));
    await mkdir(join(temp, 'lf-new-leak'));
    await mkdir(join(temp, 'other-tool'));
    for (const dir of [repo.root, worktrees, temp]) await backdate(dir, old);
    const recentIndex = join(repo.root, '.git', 'worktrees', 'recent', 'index');
    await utimes(recentIndex, new Date(), new Date());
    const fresh = new Date();
    await utimes(join(temp, 'lf-new-leak'), fresh, fresh);
    options = {
      cwd: repo.root,
      env: repo.env,
      now: Date.now(),
      leftoverHours: 2,
      tmpDir: temp,
      scratch: undefined,
      disposable: [],
    };
  }, SLOW);

  afterAll(async () => {
    await removeFixtures();
    await Promise.all(
      made.map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });

  test(
    'lists merged and gone worktrees as safe, keeps dirty, recent and fresh ones',
    async () => {
      const found = await findLeftovers(options);
      const byPath = new Map(found.map((entry) => [entry.path, entry]));
      expect(byPath.get(join(worktrees, 'merged'))).toMatchObject({
        kind: 'worktree',
        safe: true,
      });
      expect(byPath.get(join(worktrees, 'gone'))).toMatchObject({
        kind: 'worktree',
        safe: true,
      });
      for (const name of ['dirty', 'recent', 'fresh'])
        expect(byPath.has(join(worktrees, name))).toBe(false);
      expect(byPath.get(join(worktrees, 'stray'))).toMatchObject({
        kind: 'removed-worktree',
        safe: false,
      });
      expect(byPath.get(join(temp, 'lf-old-leak'))).toMatchObject({
        kind: 'temp-dir',
        safe: true,
      });
      expect(byPath.has(join(temp, 'lf-new-leak'))).toBe(false);
      expect(byPath.has(join(temp, 'other-tool'))).toBe(false);
    },
    SLOW,
  );

  test(
    '--clean never removes a dirty or recent worktree, even when told it is safe',
    async () => {
      const forged: Leftover[] = ['dirty', 'recent'].map((name) => ({
        kind: 'worktree',
        path: join(worktrees, name),
        reason: 'forged',
        safe: true,
        bytes: 1,
      }));
      await writeFile(join(worktrees, 'recent', 'recent.txt'), 'recent');
      await repo.git('-C', join(worktrees, 'recent'), 'checkout', '--', '.');
      const out = capture();
      const result = await cleanLeftovers(forged, options, out.io);
      expect(result).toEqual({ freedBytes: 0, failed: false });
      expect(await exists(join(worktrees, 'dirty', 'dirty.txt'))).toBe(true);
      expect(await exists(join(worktrees, 'recent'))).toBe(true);
      expect(out.out.join('\n')).toContain('modified in the last hour');
    },
    SLOW,
  );

  test(
    '--clean removes the safe classes, prints each and the space freed',
    async () => {
      const found = await findLeftovers(options);
      const out = capture();
      const result = await cleanLeftovers(found, options, out.io);
      expect(result.failed).toBe(false);
      expect(await exists(join(worktrees, 'merged'))).toBe(false);
      expect(await exists(join(worktrees, 'gone'))).toBe(false);
      expect(await exists(join(temp, 'lf-old-leak'))).toBe(false);
      for (const kept of [
        join(worktrees, 'dirty', 'dirty.txt'),
        join(worktrees, 'recent'),
        join(worktrees, 'fresh'),
        join(worktrees, 'stray'),
        join(temp, 'lf-new-leak'),
        join(temp, 'other-tool'),
      ])
        expect(await exists(kept)).toBe(true);
      expect(
        await repo.git('rev-parse', '--verify', 'refs/heads/feat/merged'),
      ).not.toBe('');
      const text = out.out.join('\n');
      expect(text).toContain(`Removed ${join(worktrees, 'merged')}`);
      expect(text).toContain(`Removed ${join(temp, 'lf-old-leak')}`);
      expect(text).toMatch(/machine: freed \d+ MB/);
    },
    SLOW,
  );
});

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
