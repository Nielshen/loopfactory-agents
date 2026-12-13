import { afterAll, describe, expect, test } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from './check/shared.ts';
import { fakeGithub } from './stack/fake-github.ts';
import { parseSweepArgs, sweep } from './sweep.ts';
import {
  inUseWorktrees,
  judgeWorktree,
  mergedBranch,
  parseCwds,
  parseWorktreeList,
  unsafeIgnored,
} from './sweep/judge.ts';
import type { Worktree } from './sweep/judge.ts';
import { addWorktree } from './worktree.ts';

/** Git fixtures and fake `gh` calls take seconds; more under load. */
const SLOW = 30_000;

const DAY = 86_400_000;
const NOW = 100 * DAY;
const OPTIONS = { now: NOW, idleDays: 7, graceHours: 1 };
const CLEAN: Worktree = {
  path: '/r.worktrees/a',
  head: 'h1',
  branch: 'feat/a',
  locked: false,
  main: false,
  dirty: false,
  pushed: true,
  lastActive: NOW - 2 * DAY,
  ignored: [],
};

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe('judge', () => {
  test('removes a merged or long idle worktree, keeps open, dirty, in-use and fresh ones', () => {
    const merged = [
      {
        number: 4,
        headRefName: 'feat/a',
        headRefOid: 'h1',
        state: 'MERGED' as const,
      },
    ];
    expect(judgeWorktree(CLEAN, merged, false, OPTIONS)).toEqual({
      action: 'remove',
      reason: 'PR #4 merged',
    });
    expect(
      judgeWorktree(
        { ...CLEAN, lastActive: NOW - 60_000 },
        merged,
        false,
        OPTIONS,
      ).action,
    ).toBe('keep');
    expect(judgeWorktree(CLEAN, merged, true, OPTIONS).reason).toBe('in use');
    expect(
      judgeWorktree({ ...CLEAN, dirty: true }, merged, false, OPTIONS).action,
    ).toBe('review');
    expect(
      judgeWorktree(
        { ...CLEAN, ignored: ['notes.txt'] },
        merged,
        false,
        OPTIONS,
      ).reason,
    ).toBe('ignored files: notes.txt');
    const open = [
      {
        ...merged[0],
        state: 'OPEN' as const,
        number: 5,
        headRefOid: 'h1',
        headRefName: 'feat/a',
      },
    ];
    expect(judgeWorktree(CLEAN, open, false, OPTIONS).reason).toBe(
      'open PR #5',
    );
    expect(
      judgeWorktree({ ...CLEAN, pushed: false }, [], false, OPTIONS).reason,
    ).toBe('unpushed commits');
    expect(
      judgeWorktree({ ...CLEAN, lastActive: NOW - 9 * DAY }, [], false, OPTIONS)
        .reason,
    ).toBe('idle 9 days');
  });

  test('deletes a branch only at the merged head, never main', () => {
    const prs = [
      {
        number: 4,
        headRefName: 'feat/a',
        headRefOid: 'h1',
        state: 'MERGED' as const,
      },
    ];
    expect(mergedBranch(CLEAN, prs)).toBe('feat/a');
    expect(mergedBranch({ ...CLEAN, head: 'h2' }, prs)).toBeUndefined();
    expect(
      mergedBranch({ ...CLEAN, branch: 'main' }, [
        { number: 4, headRefName: 'main', headRefOid: 'h1', state: 'MERGED' },
      ]),
    ).toBeUndefined();
  });

  test('parses worktrees and process cwds; build output is disposable', () => {
    const list = parseWorktreeList(
      'worktree /r\nHEAD a\nbranch refs/heads/main\n\nworktree /r.worktrees/x\nHEAD b\ndetached\nlocked\n',
    );
    expect(
      list.map((entry) => [entry.path, entry.branch, entry.locked, entry.main]),
    ).toEqual([
      ['/r', 'main', false, true],
      ['/r.worktrees/x', undefined, true, false],
    ]);
    expect(parseCwds('p1\nfcwd\nn/r.worktrees/x/src\np2\nn/tmp\n')).toEqual([
      '/r.worktrees/x/src',
      '/tmp',
    ]);
    expect(
      inUseWorktrees(['/r.worktrees/x/src'], ['/r', '/r.worktrees/x']),
    ).toEqual(new Set(['/r.worktrees/x']));
    expect(
      unsafeIgnored(
        ['node_modules/', 'a/dist/', 'secret.env', 'out/'],
        ['node_modules', 'dist'],
      ),
    ).toEqual(['secret.env', 'out/']);
  });

  test('reads its flags', () => {
    expect(parseSweepArgs(['--apply', '--idle-days', '3'])).toEqual({
      apply: true,
      idleDays: 3,
    });
    expect(parseSweepArgs(['--force'])).toBeUndefined();
  });
});

describe('sweep on a temp repo', () => {
  test(
    'removes the worktree of a merged PR and its branch, keeps an open one',
    async () => {
      const gh = await fakeGithub('lf-sweep-');
      made.push(gh.root, `${gh.repo}.worktrees`);
      for (const name of ['done', 'busy']) {
        const added = await addWorktree({
          name,
          branch: `feat/${name}`,
          start: 'main',
          cwd: gh.repo,
          env: gh.env,
        });
        expect(typeof added).not.toBe('string');
        const dir = `${gh.repo}.worktrees/${name}`;
        await writeFile(join(dir, `${name}.ts`), 'export {};\n');
        await gh.git(['add', '.'], dir);
        await gh.git(['commit', '--quiet', '-m', `feat: ${name}`], dir);
        await gh.git(['push', '--quiet', 'origin', `feat/${name}`], dir);
        await gh.addPr({
          title: `feat: ${name}`,
          body: '',
          baseRefName: 'main',
          headRefName: `feat/${name}`,
        });
      }
      const merge = await gh.state();
      expect(merge.prs).toHaveLength(2);
      const head = await gh.git(['rev-parse', 'feat/done']);
      const merged = await exec(
        ['gh', 'pr', 'merge', '1', '--squash', '--match-head-commit', head],
        { cwd: gh.repo, env: gh.env },
      );
      expect(merged.code).toBe(0);
      const later = Date.now() + 2 * 3_600_000;
      const listed: string[] = [];
      const io = {
        log: (line: string) => listed.push(line),
        error: (line: string) => listed.push(line),
      };
      expect(await sweep([], io, gh.repo, gh.env, later)).toBe(0);
      expect(listed.find((line) => line.includes('feat/done'))).toStartWith(
        'remove',
      );
      expect(listed.find((line) => line.includes('feat/busy'))).toContain(
        'open PR #2',
      );
      expect(await sweep(['--apply'], io, gh.repo, gh.env, later)).toBe(0);
      expect(
        await Bun.file(join(`${gh.repo}.worktrees/done`, 'done.ts')).exists(),
      ).toBe(false);
      expect(
        await Bun.file(join(`${gh.repo}.worktrees/busy`, 'busy.ts')).exists(),
      ).toBe(true);
      expect(await gh.git(['branch', '--list', 'feat/done'])).toBe('');
      expect(await gh.git(['branch', '--list', 'feat/busy'])).toContain(
        'feat/busy',
      );
    },
    SLOW,
  );
});
