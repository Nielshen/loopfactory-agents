import { afterAll, describe, expect, test } from 'bun:test';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pinnedBranch } from './check/branch.ts';
import { tempRepo } from './stack/test-repo.ts';
import type { TempRepo } from './stack/test-repo.ts';
import { worktree } from './worktree.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function repo(): Promise<TempRepo> {
  const created = await tempRepo('lf-worktree-');
  made.push(created.root);
  return created;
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

describe('worktree add', () => {
  test('adds a pinned worktree beside the repo, on a new branch from origin/main', async () => {
    const r = await repo();
    const { io, err } = capture();
    const code = await worktree(['add', 'search'], io, r.repo, r.env);
    expect(err).toEqual([]);
    expect(code).toBe(0);
    const path = join(r.root, 'app.worktrees', 'search');
    expect(await r.git(['branch', '--show-current'], path)).toBe('feat/search');
    expect(await r.git(['rev-parse', 'HEAD'], path)).toBe(
      await r.git(['rev-parse', 'origin/main']),
    );
    expect(await pinnedBranch(path, r.env)).toBe('feat/search');
    expect(await pinnedBranch(r.repo, r.env)).toBeUndefined();
  });

  test('from inside a worktree it still lands beside the main checkout', async () => {
    const r = await repo();
    const { io } = capture();
    await worktree(['add', 'one'], io, r.repo, r.env);
    const one = join(r.root, 'app.worktrees', 'one');
    expect(
      await worktree(
        ['add', 'two', '--branch', 'fix/two', '--from', 'main'],
        io,
        one,
        r.env,
      ),
    ).toBe(0);
    const two = join(r.root, 'app.worktrees', 'two');
    expect(await r.git(['branch', '--show-current'], two)).toBe('fix/two');
    expect(await pinnedBranch(two, r.env)).toBe('fix/two');
  });

  test('checks out a branch that exists', async () => {
    const r = await repo();
    await r.git(['branch', 'feat/old']);
    const { io } = capture();
    expect(
      await worktree(['add', 'old', '--branch', 'feat/old'], io, r.repo, r.env),
    ).toBe(0);
    const path = join(r.root, 'app.worktrees', 'old');
    expect(await r.git(['branch', '--show-current'], path)).toBe('feat/old');
  });

  test('refuses a nested name, a taken path, and bad arguments', async () => {
    const r = await repo();
    const { io, err } = capture();
    expect(await worktree(['add', 'a/b'], io, r.repo, r.env)).toBe(1);
    expect(err.at(-1)).toContain('is not a worktree name');
    expect(await worktree(['add', 'x'], io, r.repo, r.env)).toBe(0);
    expect(
      await worktree(['add', 'x', '--branch', 'feat/y'], io, r.repo, r.env),
    ).toBe(1);
    expect(
      await worktree(['add', 'y', '--branch', 'feat/a..b'], io, r.repo, r.env),
    ).toBe(1);
    expect(err.at(-1)).toBe('worktree add: "feat/a..b" is not a branch name');
    expect(
      await worktree(['add', 'z', '--from', 'no-such-ref'], io, r.repo, r.env),
    ).toBe(1);
    expect(err.at(-1)).toBe('worktree add: "no-such-ref" is not a commit');
    expect(await worktree(['add'], io, r.repo, r.env)).toBe(2);
    expect(
      await worktree(
        ['add', 'x', '--from', '--upload-pack=evil'],
        io,
        r.repo,
        r.env,
      ),
    ).toBe(2);
    expect(await worktree(['remove', 'x'], io, r.repo, r.env)).toBe(2);
  });
});

describe('worktree pin-check', () => {
  test('passes on the pinned branch and without a pin, fails on another branch', async () => {
    const r = await repo();
    const { io, err } = capture();
    expect(await worktree(['pin-check'], io, r.repo, r.env)).toBe(0);
    await worktree(['add', 'pinned'], io, r.repo, r.env);
    const path = join(r.root, 'app.worktrees', 'pinned');
    expect(await worktree(['pin-check'], io, path, r.env)).toBe(0);
    await r.git(['switch', '--quiet', '-c', 'feat/other'], path);
    expect(await worktree(['pin-check'], io, path, r.env)).toBe(1);
    expect(err.at(-1)).toBe(
      'worktree pin-check: this worktree is pinned to feat/pinned but is on feat/other',
    );
  });

  test('the pin lives in the worktree git folder, not in the tree', async () => {
    const r = await repo();
    const { io } = capture();
    await worktree(['add', 'clean'], io, r.repo, r.env);
    const path = join(r.root, 'app.worktrees', 'clean');
    expect(await r.git(['status', '--porcelain'], path)).toBe('');
    const pin = await readFile(
      join(r.repo, '.git', 'worktrees', 'clean', 'loopfactory-pin'),
      'utf8',
    );
    expect(pin).toBe('feat/clean\n');
  });
});
