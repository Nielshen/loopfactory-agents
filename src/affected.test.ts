import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  planChanged,
  projectOf,
  runChangedTools,
  toolchainProjects,
} from './affected.ts';
import type { ProjectConfig } from './harness-config.ts';
import { buildImportGraph, moduleRequests } from './import-graph.ts';
import { tempRepo } from './stack/test-repo.ts';
import type { TempRepo } from './stack/test-repo.ts';
import { cargo } from './toolchains/cargo.ts';

/** Git fixtures and fake `gh` calls take seconds; more under load. */
const SLOW = 30_000;

const PROJECTS: ProjectConfig[] = [
  {
    name: 'a',
    path: 'packages/a',
    stages: { build: ['sh', '-c', 'echo built a'] },
  },
  {
    name: 'b',
    path: 'packages/b',
    stages: { build: ['sh', '-c', 'echo built b'] },
  },
  { name: 'c', path: 'packages/c', stages: {} },
];

const FILES: Record<string, string> = {
  'package.json': JSON.stringify({
    name: 'app',
    private: true,
    workspaces: ['packages/*'],
  }),
  'packages/a/package.json': JSON.stringify({ name: 'a' }),
  'packages/a/src/a.ts': 'export const a = 1;\n',
  'packages/a/src/a.test.ts':
    "import { expect, test } from 'bun:test';\nimport { a } from './a.ts';\ntest('a', () => { expect(a).toBe(1); });\n",
  'packages/b/package.json': JSON.stringify({ name: 'b' }),
  'packages/b/src/b.ts': "export { a as b } from '../../a/src/a.ts';\n",
  'packages/b/src/b.test.ts':
    "import { expect, test } from 'bun:test';\nimport { b } from './b.ts';\ntest('b', () => { expect(b).toBe(1); });\n",
  'packages/c/package.json': JSON.stringify({ name: 'c' }),
  'packages/c/fixtures/data.json': '{"c": 3}\n',
  'packages/c/src/c.test.ts':
    "import { expect, test } from 'bun:test';\ntest('c', async () => { const data = await import('../fixtures/data.json'); expect(data.c).toBe(3); });\n",
};

/** A three-project repo on a feature branch, nothing changed yet. */
async function projects(): Promise<TempRepo> {
  const repo = await tempRepo('lf-affected-');
  for (const [file, text] of Object.entries(FILES)) {
    await mkdir(dirname(join(repo.repo, file)), { recursive: true });
    await writeFile(join(repo.repo, file), text);
  }
  await repo.git(['add', '.']);
  await repo.git(['commit', '--quiet', '-m', 'feat: projects']);
  await repo.git(['switch', '--quiet', '-c', 'feat/change']);
  return repo;
}

describe('planChanged', () => {
  const edges: Record<string, string[]> = {
    'packages/a/src/a.ts': ['packages/a/src/a.test.ts', 'packages/b/src/b.ts'],
    'packages/b/src/b.ts': ['packages/b/src/b.test.ts'],
    'packages/c/src/loader.ts': ['packages/c/src/loader.test.ts'],
  };
  const graph = {
    files: [
      ...Object.keys(FILES).filter((file) => file.endsWith('.ts')),
      'packages/c/src/loader.ts',
      'packages/c/src/loader.test.ts',
    ],
    opaque: ['packages/c/src/loader.ts'],
    dependentsOf: (targets: readonly string[]): string[] => {
      const seen = new Set(targets);
      const queue = [...targets];
      for (let next = queue.shift(); next !== undefined; next = queue.shift())
        for (const importer of edges[next] ?? [])
          if (!seen.has(importer)) {
            seen.add(importer);
            queue.push(importer);
          }
      return [...seen];
    },
  };
  const plan = (files: string[], deleted: string[] = []) =>
    planChanged({ files, deleted }, PROJECTS, graph);

  test('a changed module runs the tests that import it at any depth, and only its project', () => {
    const changed = plan(['packages/a/src/a.ts']);
    expect(changed.tests).toEqual([
      'packages/a/src/a.test.ts',
      'packages/b/src/b.test.ts',
    ]);
    expect(changed.projects.map((project) => project.name)).toEqual(['a']);
  });

  test('a changed fixture or skill text runs every test of its project', () => {
    expect(plan(['packages/c/fixtures/data.json']).tests).toEqual([
      'packages/c/src/c.test.ts',
      'packages/c/src/loader.test.ts',
    ]);
    expect(
      plan(['packages/c/skills/x/SKILL.md']).projects.map(
        (project) => project.name,
      ),
    ).toEqual(['c']);
    expect(plan(['packages/c/skills/x/SKILL.md']).tests).toHaveLength(2);
  });

  test('a doc runs no test; a root config runs all of them', () => {
    expect(plan(['docs/plan/index.md']).tests).toEqual([]);
    expect(plan(['README.md']).tests).toEqual([]);
    const all = plan(['package.json']);
    expect(all.tests).toHaveLength(4);
    expect(all.projects.map((project) => project.name)).toEqual([
      'root',
      'a',
      'b',
      'c',
    ]);
  });

  test('a deleted module runs the tests of its project and counts for types', () => {
    const deleted = plan([], ['packages/b/src/b.ts']);
    expect(deleted.tests).toEqual(['packages/b/src/b.test.ts']);
    expect(deleted.projects.map((project) => project.name)).toEqual(['b']);
    expect(deleted.deleted).toEqual(['packages/b/src/b.ts']);
  });

  test('a file that imports by a computed name depends on every module of its project', () => {
    const changed = plan(['packages/c/src/c.ts']);
    expect(changed.tests).toContain('packages/c/src/loader.test.ts');
    expect(plan(['packages/a/src/a.ts']).tests).not.toContain(
      'packages/c/src/loader.test.ts',
    );
  });

  test('a file belongs to the deepest project that holds it', () => {
    const nested = [
      ...PROJECTS,
      { name: 'a-sub', path: 'packages/a/sub', stages: {} },
    ];
    expect(projectOf('packages/a/sub/x.ts', nested)?.name).toBe('a-sub');
    expect(
      projectOf('scripts/x.ts', [{ name: 'root', path: '.', stages: {} }])
        ?.name,
    ).toBe('root');
  });
});

describe('toolchainProjects', () => {
  test("a project runs its toolchain's steps when a changed file under it matches the toolchain's affects", () => {
    const projects: ProjectConfig[] = [
      { name: 'root', path: '.', stages: {} },
      { name: 'app', path: 'apps/app', stages: {} },
    ];
    const toolchainsOf = (dir: string) =>
      dir.endsWith('apps/app') ? [cargo] : [];
    const picked = (changed: string[]): string[] =>
      toolchainProjects('/repo', projects, changed, toolchainsOf).map(
        (project) => project.name,
      );
    expect(picked(['apps/app/src/lib.rs'])).toEqual(['app']);
    expect(picked(['apps/app/Cargo.lock', 'README.md'])).toEqual(['app']);
    expect(picked(['apps/app/wit/world.wit'])).toEqual(['app']);
    expect(picked(['apps/app/web/src/app/main.ts'])).toEqual(['app']);
    expect(picked(['apps/app/README.md', 'src/lib.rs'])).toEqual([]);
    expect(picked(['harness.config.ts'])).toEqual(['app']);
  });
});

describe('import graph', () => {
  test('reads imports, re-exports and literal dynamic imports; a computed one makes the file opaque', () => {
    const literal = moduleRequests(
      'x.ts',
      "import a from './a.ts';\nexport * from './b.ts';\nexport { c } from './c.ts';\nconst d = import('./d.ts');\n",
    );
    expect(literal).toEqual({
      specifiers: ['./a.ts', './b.ts', './c.ts', './d.ts'],
      opaque: false,
    });
    expect(moduleRequests('y.ts', 'const e = import(name);\n').opaque).toBe(
      true,
    );
    expect(
      moduleRequests('z.ts', 'const f = import(`./${name}.ts`);\n').opaque,
    ).toBe(true);
  });

  test(
    'finds importers at any depth inside the repo',
    async () => {
      const repo = await projects();
      const graph = await buildImportGraph(repo.repo);
      expect(graph.importersOf(['packages/a/src/a.ts'])).toEqual([
        'packages/a/src/a.test.ts',
        'packages/b/src/b.ts',
      ]);
      expect(graph.dependentsOf(['packages/a/src/a.ts'])).toContain(
        'packages/b/src/b.test.ts',
      );
    },
    SLOW,
  );
});

describe('check --changed tools', () => {
  test(
    'a diff in one project runs its stage and its affected tests only',
    async () => {
      const repo = await projects();
      await writeFile(
        join(repo.repo, 'packages/a/src/a.ts'),
        'export const a = 1; // changed\n',
      );
      const results = await runChangedTools(repo.repo, {
        base: 'main',
        env: repo.env,
        projects: PROJECTS,
        lint: false,
        hasTsconfig: () => false,
      });
      const byName = new Map(results.map((result) => [result.name, result]));
      expect([...byName.keys()].toSorted()).toEqual([
        'a:build',
        'format',
        'tests',
      ]);
      expect(byName.get('a:build')?.output).toContain('built a');
      const tests = byName.get('tests');
      expect(tests?.code).toBe(0);
      expect(tests?.output).toContain('a.test.ts');
      expect(tests?.output).toContain('b.test.ts');
      expect(tests?.output).not.toContain('c.test.ts');
    },
    SLOW,
  );

  test(
    'a delete-only change still runs the type check and the tests of its project',
    async () => {
      const repo = await projects();
      await repo.git(['rm', '--quiet', 'packages/b/src/b.ts']);
      const results = await runChangedTools(repo.repo, {
        base: 'main',
        env: repo.env,
        projects: PROJECTS,
        lint: false,
        hasTsconfig: (dir) => dir === '.',
      });
      const byName = new Map(results.map((result) => [result.name, result]));
      expect(byName.has('types')).toBe(true);
      expect(byName.get('format')?.skipped).toBe('no changed files');
      const tests = byName.get('tests');
      expect(tests?.output).toContain('b.test.ts');
      expect(tests?.code).not.toBe(0);
    },
    SLOW,
  );

  test(
    'without a change nothing runs, and an unknown base is reported',
    async () => {
      const repo = await projects();
      const request = {
        env: repo.env,
        projects: PROJECTS,
        lint: false,
        hasTsconfig: () => false,
      };
      const quiet = await runChangedTools(repo.repo, {
        ...request,
        base: 'main',
      });
      expect(
        quiet.every(
          (result) => result.code === 0 && result.skipped !== undefined,
        ),
      ).toBe(true);
      const unknown = await runChangedTools(repo.repo, {
        ...request,
        base: 'nowhere',
      });
      expect(unknown).toEqual([
        {
          name: 'changed',
          code: 1,
          output: 'no base to compare with: nowhere does not resolve',
        },
      ]);
    },
    SLOW,
  );
});
