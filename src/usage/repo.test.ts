import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLI_SCRIPT } from './cli-verbs.ts';
import { NO_REPO, repoResolver, verbScripts } from './repo.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function temp(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-usage-repo-'));
  made.push(dir);
  return dir;
}

async function tree(): Promise<string> {
  const dir = await temp();
  await mkdir(join(dir, 'shop', '.git', 'worktrees', 'task-1'), {
    recursive: true,
  });
  await mkdir(join(dir, 'shop', 'src'), { recursive: true });
  await mkdir(join(dir, 'shop.worktrees', 'task-1'), { recursive: true });
  await writeFile(
    join(dir, 'shop.worktrees', 'task-1', '.git'),
    `gitdir: ${join(dir, 'shop', '.git', 'worktrees', 'task-1')}\n`,
  );
  await mkdir(join(dir, 'plain'), { recursive: true });
  return dir;
}

describe('repoResolver', () => {
  test('names the repo of a directory inside it', async () => {
    const dir = await tree();
    const { repoOf } = repoResolver();
    expect(repoOf(join(dir, 'shop', 'src'))).toEqual({
      name: 'shop',
      root: join(dir, 'shop'),
    });
  });

  test('counts a worktree for the repo it was added from', async () => {
    const dir = await tree();
    expect(
      repoResolver().repoOf(join(dir, 'shop.worktrees', 'task-1')),
    ).toEqual({
      name: 'shop',
      root: join(dir, 'shop.worktrees', 'task-1'),
    });
  });

  test('counts a deleted directory for the repo above it or its worktrees folder', async () => {
    const dir = await tree();
    const { repoOf } = repoResolver();
    expect(repoOf(join(dir, 'shop', 'gone', 'deeper')).name).toBe('shop');
    expect(repoOf(join(dir, 'shop.worktrees', 'task-2')).name).toBe('shop');
  });

  test('has no repo outside every repo', async () => {
    const dir = await tree();
    expect(repoResolver().repoOf(join(dir, 'plain'))).toEqual({
      name: NO_REPO,
    });
  });

  test('reads the verb scripts of the repo root', async () => {
    const dir = await tree();
    await writeFile(
      join(dir, 'shop', 'package.json'),
      JSON.stringify({ scripts: { check: 'loopfactory check' } }),
    );
    const { scriptsFor } = repoResolver();
    expect([...scriptsFor(join(dir, 'shop', 'src'))]).toEqual([
      ['check', 'check'],
    ]);
    expect([...scriptsFor(join(dir, 'plain'))]).toEqual([]);
  });
});

describe('verbScripts', () => {
  test('keeps only scripts that run a verb', async () => {
    const dir = await temp();
    await writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        scripts: {
          check: 'bun bin/loopfactory check',
          fix: 'bun bin/loopfactory check --fix',
          loopfactory: 'bun bin/loopfactory',
          test: 'bun test',
          odd: 42,
        },
      }),
    );
    expect([...verbScripts(dir)]).toEqual([
      ['check', 'check'],
      ['fix', 'check'],
      ['loopfactory', CLI_SCRIPT],
    ]);
  });

  test('is empty without a readable package.json', async () => {
    const dir = await temp();
    expect(verbScripts(dir).size).toBe(0);
    await writeFile(join(dir, 'package.json'), '{');
    expect(verbScripts(dir).size).toBe(0);
  });
});
