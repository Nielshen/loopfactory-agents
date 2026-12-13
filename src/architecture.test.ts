import { afterAll, describe, expect, test } from 'bun:test';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { architecture, parseArchitectureArgs } from './architecture.ts';
import { capture, fixtureRepo, removeFixtures } from './quality/test-repo.ts';
import type { FixtureRepo } from './quality/test-repo.ts';

afterAll(removeFixtures);

/**
 * `main` holds two workspace packages, `app` (depends on nothing yet) and
 * `@fixture/core`, a configured `scripts` part and docs; the repo then
 * switches to `feature`.
 */
async function monorepo(): Promise<FixtureRepo> {
  const repo = await fixtureRepo('lf-architecture-', {
    'package.json': JSON.stringify({
      name: 'fixture',
      private: true,
      workspaces: ['packages/*'],
    }),
    'harness.config.ts':
      "export default { architecture: { parts: [{ id: 'core', label: 'core', paths: ['packages/core'] }, { id: 'tools', paths: ['scripts'] }] } };\n",
    'packages/core/package.json': JSON.stringify({
      name: '@fixture/core',
      type: 'module',
      exports: { '.': './src/index.ts' },
    }),
    'packages/core/src/index.ts': "export { leaf } from './leaf.ts';\n",
    'packages/core/src/leaf.ts': 'export const leaf = 1;\n',
    'packages/core/src/leaf.test.ts':
      "import { leaf } from './leaf.ts';\nexport const seen = leaf;\n",
    'packages/app/package.json': JSON.stringify({
      name: 'app',
      type: 'module',
    }),
    'packages/app/src/main.ts': 'export const main = 1;\n',
    'scripts/build.ts': 'export const build = 1;\n',
    'docs/guide.md': '# Guide\n',
  });
  await mkdir(join(repo.root, 'node_modules/@fixture'), { recursive: true });
  await symlink(
    '../../packages/core',
    join(repo.root, 'node_modules/@fixture/core'),
  );
  await repo.git('switch', '--quiet', '-c', 'feature');
  return repo;
}

async function run(
  repo: FixtureRepo,
  args: string[],
  env: Record<string, string | undefined> = repo.env,
): Promise<{ code: number; out: string; err: string }> {
  const { io, out, err } = capture();
  const code = await architecture(args, io, repo.root, env);
  return { code, out: out.join('\n'), err: err.join('\n') };
}

/** The change most tests look at: core's leaf changes, app starts to import core, a doc mentions app. */
async function change(repo: FixtureRepo): Promise<void> {
  await repo.commit('feat: use core', {
    'packages/core/src/leaf.ts': 'export const leaf = 2;\n',
    'packages/app/package.json': JSON.stringify({
      name: 'app',
      type: 'module',
      dependencies: { '@fixture/core': 'workspace:*' },
    }),
    'packages/app/src/main.ts':
      "import { leaf } from '@fixture/core';\nexport const main = leaf;\n",
    'docs/guide.md': '# Guide\n\nThe app lives in packages/app/.\n',
    'assets/logo.svg': '<svg/>\n',
  });
}

describe('architecture', () => {
  test('prints the table with blast radius, tests, mentions and non-code changes', async () => {
    const repo = await monorepo();
    await change(repo);
    const result = await run(repo, ['--base', 'main']);
    expect(result.code).toBe(0);
    const lines = result.out.split('\n');
    expect(lines[2]).toBe('Changed vs `main`: 4 unit(s) in core, docs, app');
    expect(lines).toContain(
      '| core / leaf | modified | 1 | +1 −1 | High (2/3, depth 2) | 1 | – | – |',
    );
    expect(lines).toContain(
      '| app / main | modified | 1 | +2 −1 | Low (0/0, depth 0) | ⚠ none | – | – |',
    );
    expect(lines).toContain(
      '| docs / docs | modified | 1 | +2 −0 | – | – | – | app |',
    );
    expect(lines).toContain('- `assets/logo.svg` (added)');
    // Without --mcp nothing outside git is touched and nothing is missing.
    expect(result.out).not.toContain('> ⚠');
  });

  test('--json lists new imports, new edges between parts and every unit', async () => {
    const repo = await monorepo();
    await change(repo);
    const result = await run(repo, ['--base', 'main', '--json']);
    expect(result.code).toBe(0);
    const json = JSON.parse(result.out) as {
      units: {
        id: string;
        imports: string[];
        newImports: string[];
        mentions: string[];
        tests: string[];
      }[];
      newSystemEdges: unknown[];
      touched: string[];
    };
    expect(json.newSystemEdges).toEqual([{ from: 'packages_app', to: 'core' }]);
    const byId = new Map(json.units.map((unit) => [unit.id, unit]));
    expect(byId.get('packages_app__main')).toMatchObject({
      imports: ['core'],
      newImports: ['core'],
    });
    expect(byId.get('core__leaf')?.tests).toEqual([
      'packages/core/src/leaf.test.ts',
    ]);
    expect(byId.get('docs__docs')).toMatchObject({
      imports: [],
      mentions: ['packages_app'],
    });
  });

  test('is read-only and sees uncommitted work with --worktree', async () => {
    const repo = await monorepo();
    await repo.write({
      'scripts/release.ts':
        "import { build } from './build.ts';\nexport const release = build;\n",
    });
    const before = await repo.git('status', '--porcelain');
    const committed = await run(repo, ['--base', 'main']);
    expect(committed.out).toContain('No changes vs `main`.');
    const worktree = await run(repo, ['--base', 'main', '--worktree']);
    expect(worktree.out).toContain('| tools / release | added | 1 | +2 −0 |');
    expect(await repo.git('status', '--porcelain')).toBe(before);
  });

  test('takes hotspots from a codebase-memory binary when there is one', async () => {
    const repo = await monorepo();
    await change(repo);
    const stub = join(repo.root, 'memory-stub');
    await writeFile(
      stub,
      `#!${process.execPath}
const [, tool, raw] = process.argv.slice(2);
const args = JSON.parse(raw);
if (tool === 'index_repository') console.log(JSON.stringify({ status: 'indexed', project: 'fixture' }));
else if (args.query.startsWith('MATCH (f:Function)')) console.log(JSON.stringify({ status: 'success', columns: [], rows: [['decide', 'packages/core/src/leaf.ts', 14]], total: 1 }));
else console.log(JSON.stringify({ status: 'success', columns: [], rows: [], total: 0 }));
`,
    );
    await chmod(stub, 0o755);
    const result = await run(repo, ['--base', 'main', '--mcp'], {
      ...repo.env,
      CODEBASE_MEMORY_MCP: stub,
    });
    expect(result.code).toBe(0);
    expect(result.out).toContain('| decide (fan-in 0, cx 14) |');
    expect(result.out).not.toContain('> ⚠');
    const missing = await run(repo, ['--base', 'main', '--mcp'], {
      ...repo.env,
      CODEBASE_MEMORY_MCP: join(repo.root, 'missing'),
    });
    expect(missing.code).toBe(0);
    expect(missing.out).toContain('> ⚠ codebase-memory unavailable:');
  });

  test('an unknown base fails; a usage error exits 2', async () => {
    const repo = await monorepo();
    expect((await run(repo, ['--base', 'nowhere'])).code).toBe(1);
    expect((await run(repo, ['--pr'])).code).toBe(2);
    expect(parseArchitectureArgs(['--base'])).toBeUndefined();
    expect(parseArchitectureArgs([])).toEqual({
      base: 'origin/main',
      worktree: false,
      mcp: false,
      json: false,
    });
  });
});
