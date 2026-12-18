import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  blastRadius,
  blastRadiusCommand,
  parseBlastArgs,
} from './blast-radius.ts';
import { capture, fixtureRepo, removeFixtures } from './quality/test-repo.ts';
import type { FixtureRepo } from './quality/test-repo.ts';

afterAll(removeFixtures);

/**
 * `main` holds a small monorepo: a workspace package `@fixture/core` linked
 * into node_modules, a chain `leaf` <- `mid` <- `top`, and two files `base`
 * and `branch` nobody imports. The repo then switches to `feature`.
 */
async function monorepo(
  files: Record<string, string> = {},
  link = true,
): Promise<FixtureRepo> {
  const repo = await fixtureRepo('lf-blast-', {
    'package.json': JSON.stringify({
      name: 'fixture',
      private: true,
      workspaces: ['packages/*'],
    }),
    'tsconfig.json': JSON.stringify({
      compilerOptions: { module: 'preserve', moduleResolution: 'bundler' },
    }),
    'packages/core/package.json': JSON.stringify({
      name: '@fixture/core',
      private: true,
      type: 'module',
      exports: { '.': './src/index.ts' },
    }),
    'packages/core/src/index.ts': 'export const core = 1;\n',
    'src/engine.ts':
      "import { core } from '@fixture/core';\nexport const engine = core;\n",
    'src/engine.test.ts':
      "import type { core } from '@fixture/core';\nexport type Core = typeof core;\n",
    'src/leaf.ts': 'export const leaf = 1;\n',
    'src/mid.ts': "import { leaf } from './leaf';\nexport const mid = leaf;\n",
    'src/top.ts': "import { mid } from './mid';\nexport const top = mid;\n",
    'src/base.ts': 'export const base = 1;\n',
    'src/branch.ts': 'export const branch = 1;\n',
    ...files,
  });
  if (link) {
    await mkdir(join(repo.root, 'node_modules/@fixture'), { recursive: true });
    await symlink(
      '../../packages/core',
      join(repo.root, 'node_modules/@fixture/core'),
    );
  }
  await repo.git('switch', '--quiet', '-c', 'feature');
  return repo;
}

async function run(
  repo: FixtureRepo,
  args: string[] = ['main'],
): Promise<{ code: number; out: unknown; err: string }> {
  const { io, out, err } = capture();
  const code = await blastRadiusCommand(args, io, repo.root, repo.env);
  return {
    code,
    out: out.length > 0 ? JSON.parse(out.join('\n')) : undefined,
    err: err.join('\n'),
  };
}

describe('blast-radius', () => {
  test('a changed workspace module with two importers is Medium', async () => {
    const repo = await monorepo();
    await repo.commit('change core', {
      'packages/core/src/index.ts': 'export const core = 2;\n',
    });
    expect((await run(repo)).out).toEqual({
      changedFiles: 1,
      buildFiles: 0,
      directDependents: 2,
      transitiveDependents: 2,
      impactDepth: 1,
      unfollowedImporters: 0,
      risk: 'Medium',
    });
  });

  test('an import chain gives depth and transitive counts', async () => {
    const repo = await monorepo();
    await repo.commit('change leaf', {
      'src/leaf.ts': 'export const leaf = 2;\n',
    });
    expect((await run(repo)).out).toEqual({
      changedFiles: 1,
      buildFiles: 0,
      directDependents: 1,
      transitiveDependents: 2,
      impactDepth: 2,
      unfollowedImporters: 0,
      risk: 'High',
    });
  });

  test('three direct importers (import, re-export, dynamic import) are High', async () => {
    const repo = await monorepo({
      'src/one.ts': "import { base } from './base';\nexport const a = base;\n",
      'src/two.ts': "export { base } from './base';\n",
      'src/three.ts':
        "export async function load() {\n  return import('./base');\n}\n",
    });
    await repo.commit('change base', {
      'src/base.ts': 'export const base = 2;\n',
    });
    expect((await run(repo)).out).toMatchObject({
      directDependents: 3,
      transitiveDependents: 3,
      impactDepth: 1,
      unfollowedImporters: 0,
      risk: 'High',
    });
  });

  test('the default scope counts committed changes only', async () => {
    const repo = await monorepo();
    await repo.commit('change branch', {
      'src/branch.ts': 'export const branch = 2;\n',
    });
    await repo.write({
      'src/leaf.ts': 'export const leaf = 3;\n',
      'src/watcher.ts':
        "import { branch } from './branch';\nexport const seen = branch;\n",
      'src/untracked.tsx': 'export const v = 1;\n',
    });
    expect((await run(repo)).out).toEqual({
      changedFiles: 1,
      buildFiles: 0,
      directDependents: 0,
      transitiveDependents: 0,
      impactDepth: 0,
      unfollowedImporters: 0,
      risk: 'Low',
    });
  });

  test('--worktree sees uncommitted and untracked changes, each file once', async () => {
    const repo = await monorepo();
    await repo.commit('change branch', {
      'src/branch.ts': 'export const branch = 2;\n',
    });
    await repo.write({
      'src/leaf.ts': 'export const leaf = 3;\n',
      'src/branch.ts': 'export const branch = 3;\n',
      'src/watcher.ts':
        "import { branch } from './branch';\nexport const seen = branch;\n",
      'notes.md': '# not code\n',
    });
    expect((await run(repo, ['--worktree', 'main'])).out).toEqual({
      changedFiles: 3,
      buildFiles: 0,
      directDependents: 1,
      transitiveDependents: 2,
      impactDepth: 2,
      unfollowedImporters: 0,
      risk: 'High',
    });
  });

  test('--base counts only the changes above a stacked parent branch', async () => {
    const repo = await monorepo();
    await repo.commit('parent task', {
      'src/leaf.ts': 'export const leaf = 2;\n',
    });
    await repo.git('switch', '--quiet', '-c', 'child');
    await repo.commit('child task', {
      'src/branch.ts': 'export const branch = 2;\n',
    });
    const own = {
      changedFiles: 1,
      buildFiles: 0,
      directDependents: 0,
      transitiveDependents: 0,
      impactDepth: 0,
      unfollowedImporters: 0,
      risk: 'Low',
    };
    expect((await run(repo, ['--base', 'feature'])).out).toEqual(own);
    expect((await run(repo, ['--worktree', '--base', 'feature'])).out).toEqual(
      own,
    );
    expect((await run(repo, ['main'])).out).toMatchObject({
      changedFiles: 2,
      buildFiles: 0,
      directDependents: 1,
    });
  });

  test('a deleted module still imported counts its importers, relative or through a tsconfig alias', async () => {
    const repo = await monorepo({
      // tsconfig files allow comments and trailing commas.
      'tsconfig.json':
        '{ "compilerOptions": { "module": "preserve", "moduleResolution": "bundler", // aliases\n "paths": { "~/*": ["./src/*"] }, } }\n',
      'src/lib/a.ts': 'export const a = 1;\n',
      'src/one.ts': "import { a } from './lib/a.js';\nexport const one = a;\n",
      'src/two.ts': "import { a } from '~/lib/a';\nexport const two = a;\n",
      'src/three.ts':
        "import a = require('./lib/a');\nexport const three = a;\n",
      'src/four.ts': "export const four = () => import(`./lib/${'a'}.ts`);\n",
    });
    await repo.git('rm', '--quiet', 'src/lib/a.ts');
    await repo.git('commit', '--quiet', '-m', 'remove a');
    expect((await run(repo)).out).toEqual({
      changedFiles: 1,
      buildFiles: 0,
      directDependents: 3,
      transitiveDependents: 3,
      impactDepth: 1,
      unfollowedImporters: 1,
      risk: 'High',
    });
  });

  test('a renamed module counts the files that still import the old path', async () => {
    const repo = await monorepo();
    await repo.git('mv', 'src/leaf.ts', 'src/leaves.ts');
    expect((await run(repo, ['--worktree', 'main'])).out).toMatchObject({
      changedFiles: 2,
      directDependents: 1,
      transitiveDependents: 2,
      risk: 'High',
    });
  });

  test('a changed build file is High even without a changed source file', async () => {
    const repo = await monorepo();
    await repo.commit('paths', {
      'tsconfig.json': JSON.stringify({ compilerOptions: { paths: {} } }),
    });
    expect((await run(repo)).out).toMatchObject({
      changedFiles: 0,
      buildFiles: 1,
      risk: 'High',
    });
  });

  test('an unlinked workspace package is Unavailable with exit 1, never Low', async () => {
    const repo = await monorepo({}, false);
    await repo.commit('change core', {
      'packages/core/src/index.ts': 'export const core = 2;\n',
    });
    const result = await run(repo);
    expect(result.code).toBe(1);
    expect(result.out).toBeUndefined();
    const error = JSON.parse(result.err) as { risk: string; error: string };
    expect(error.risk).toBe('Unavailable');
    expect(error.error).toMatch(
      /workspace package @fixture\/core imported by src\/engine(\.test)?\.ts does not resolve inside the repository; run bun install/,
    );
  });

  test('outside a git work tree the risk is Unavailable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-blast-none-'));
    await writeFile(join(dir, 'a.ts'), 'export const a = 1;\n');
    const { io, out, err } = capture();
    const code = await blastRadiusCommand(['main'], io, dir, {
      PATH: process.env.PATH,
      GIT_CEILING_DIRECTORIES: dir,
    });
    await rm(dir, { recursive: true, force: true });
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(JSON.parse(err.join('\n'))).toMatchObject({ risk: 'Unavailable' });
  });

  test('an unknown base is an error, not an empty low-risk change', async () => {
    const result = await run(await monorepo(), ['missing-base']);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.err)).toMatchObject({ risk: 'Unavailable' });
  });
});

describe('arguments', () => {
  test.each([
    [['--base']],
    [['--base', '--worktree']],
    [['--base', 'a', 'b']],
    [['-x']],
  ])('rejects %j', (args) => {
    expect(parseBlastArgs(args)).toBeUndefined();
  });

  test('defaults to origin/main', () => {
    expect(parseBlastArgs([])).toEqual({
      worktree: false,
      base: 'origin/main',
    });
    expect(parseBlastArgs(['--worktree', '--base', 'x'])).toEqual({
      worktree: true,
      base: 'x',
    });
  });
});

describe('blastRadius walk', () => {
  test('stops at the depth bound and ignores cycles', () => {
    const chain = (files: readonly string[]): string[] =>
      files.map((file) => String(Number(file) + 1));
    expect(blastRadius(['0'], chain, 3)).toEqual({
      direct: 1,
      transitive: 3,
      depth: 3,
      risk: 'High',
    });
    const cycle = (files: readonly string[]): string[] =>
      files.map((file) => (file === 'a' ? 'b' : 'a'));
    expect(blastRadius(['a'], cycle)).toEqual({
      direct: 1,
      transitive: 1,
      depth: 1,
      risk: 'Medium',
    });
  });
});
