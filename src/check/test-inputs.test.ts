import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { changedFiles } from '../affected.ts';
import { exec } from './shared.ts';
import { planSkips } from './test-inputs.ts';
import type { SkipGraph } from './test-inputs.ts';

/** A graph from `importer -> imported` edges. */
function graph(
  files: readonly string[],
  edges: readonly (readonly [string, string])[],
  opaque: readonly string[] = [],
  unresolved: readonly string[] = [],
): SkipGraph {
  return {
    files,
    opaque,
    unresolved: unresolved.map((file) => ({ file })),
    dependentsOf: (targets) => {
      const seen = new Set(targets);
      const queue = [...targets];
      for (let next = queue.shift(); next !== undefined; next = queue.shift())
        for (const [importer, imported] of edges)
          if (imported === next && !seen.has(importer)) {
            seen.add(importer);
            queue.push(importer);
          }
      return [...seen];
    },
  };
}

const FILES = [
  'test/slow.test.ts',
  'test/policy.test.ts',
  'test/other.test.ts',
  'src/jobs.ts',
  'src/render.ts',
];
const EDGES = [
  ['test/slow.test.ts', 'src/jobs.ts'],
  ['test/policy.test.ts', 'src/render.ts'],
  ['test/other.test.ts', 'src/render.ts'],
] as const;
const GROUPS = [
  { tests: ['test/slow.test.ts'], paths: ['jobs/**'] },
  { tests: ['test/policy.test.ts'], paths: ['policies/**', 'dist/**'] },
];

const change = (files: string[], deleted: string[] = []) => ({
  files,
  deleted,
});

describe('planSkips', () => {
  test('skips a group whose paths, tests and imported modules did not change', () => {
    expect(
      planSkips(change(['docs/a.md']), GROUPS, graph(FILES, EDGES)),
    ).toEqual(['test/policy.test.ts', 'test/slow.test.ts']);
  });

  test('a test outside every group always runs', () => {
    const skipped = planSkips(change(['x.yaml']), GROUPS, graph(FILES, EDGES));
    expect(skipped).not.toContain('test/other.test.ts');
  });

  test('a changed file under a group path runs the group', () => {
    expect(
      planSkips(change(['policies/a.yaml']), GROUPS, graph(FILES, EDGES)),
    ).toEqual(['test/slow.test.ts']);
  });

  test('a changed module a test imports runs that test', () => {
    expect(
      planSkips(change(['src/jobs.ts']), GROUPS, graph(FILES, EDGES)),
    ).toEqual(['test/policy.test.ts']);
  });

  test('a changed test file runs itself', () => {
    expect(
      planSkips(change(['test/policy.test.ts']), GROUPS, graph(FILES, EDGES)),
    ).toEqual(['test/slow.test.ts']);
  });

  test('a file with a computed import counts as importing every changed module', () => {
    const files = [...FILES, 'src/loader.ts', 'src/new.ts'];
    const edges = [...EDGES, ['test/slow.test.ts', 'src/loader.ts'] as const];
    expect(
      planSkips(
        change(['src/new.ts']),
        GROUPS,
        graph(files, edges, ['src/loader.ts']),
      ),
    ).toEqual(['test/policy.test.ts']);
  });

  test('a changed root config file or a deleted module skips nothing', () => {
    expect(
      planSkips(change(['bun.lock']), GROUPS, graph(FILES, EDGES)),
    ).toEqual([]);
    expect(
      planSkips(change([], ['src/gone.ts']), GROUPS, graph(FILES, EDGES)),
    ).toEqual([]);
    // A deleted test file is no module anything imports.
    expect(
      planSkips(change([], ['test/gone.test.ts']), GROUPS, graph(FILES, EDGES)),
    ).toEqual(['test/policy.test.ts', 'test/slow.test.ts']);
  });

  test('a test in two groups runs when either group is touched', () => {
    const groups = [
      ...GROUPS,
      { tests: ['test/*.test.ts'], paths: ['shared/**'] },
    ];
    expect(
      planSkips(change(['shared/x.sh']), groups, graph(FILES, EDGES)),
    ).toEqual([]);
    expect(
      planSkips(change(['jobs/x.sh']), groups, graph(FILES, EDGES)),
    ).toEqual(['test/other.test.ts', 'test/policy.test.ts']);
  });

  test('a changed or deleted file a test imports that is no module runs that test', () => {
    const edges = [
      ...EDGES,
      ['test/slow.test.ts', 'test/fixtures/cases.json'] as const,
    ];
    const files = [...FILES, 'test/fixtures/cases.json'];
    expect(
      planSkips(
        change(['test/fixtures/cases.json']),
        GROUPS,
        graph(files, edges),
      ),
    ).toEqual(['test/policy.test.ts']);
    // Deleted, the import resolves nowhere: the importer counts as changed.
    expect(
      planSkips(
        change([], ['test/fixtures/cases.json']),
        GROUPS,
        graph(FILES, EDGES, [], ['test/slow.test.ts']),
      ),
    ).toEqual(['test/policy.test.ts']);
  });

  test('a changed preload file, or a module it imports, skips nothing', () => {
    const files = [...FILES, 'test/setup.ts', 'test/env.ts'];
    const edges = [...EDGES, ['test/setup.ts', 'test/env.ts'] as const];
    for (const changed of ['test/setup.ts', 'test/env.ts'])
      expect(
        planSkips(change([changed]), GROUPS, graph(files, edges), [
          './test/setup.ts',
        ]),
      ).toEqual([]);
    expect(
      planSkips(change(['docs/a.md']), GROUPS, graph(files, edges), [
        './test/setup.ts',
      ]),
    ).toEqual(['test/policy.test.ts', 'test/slow.test.ts']);
  });

  test('no change at all skips nothing', () => {
    expect(planSkips(change([]), GROUPS, graph(FILES, EDGES))).toEqual([]);
  });

  test('a changed symlink or submodule under a group path runs the group', () => {
    expect(
      planSkips(
        { files: [], deleted: [], other: ['jobs/vendor'] },
        GROUPS,
        graph(FILES, EDGES),
      ),
    ).toEqual(['test/policy.test.ts']);
  });
});

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-inputs-'));
  made.push(root);
  await git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, 'a.txt'), 'a\n');
  await writeFile(join(root, 'b.txt'), 'b\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

describe('changedFiles', () => {
  test('throws when git cannot compare with the base', async () => {
    const root = await repo();
    const error = await changedFiles(root, 'no-such-ref', {}).then(
      () => undefined,
      (failure: unknown) => failure,
    );
    expect(error instanceof Error ? error.message : '').toContain(
      'git diff against no-such-ref failed',
    );
  });

  test('a changed symlink counts, as `other`', async () => {
    const root = await repo();
    await symlink('a.txt', join(root, 'link'));
    await git(root, 'add', 'link');
    await git(root, 'commit', '-q', '-m', 'link');
    await rm(join(root, 'link'));
    await symlink('b.txt', join(root, 'link'));
    expect(await changedFiles(root, 'HEAD', {})).toEqual({
      files: [],
      deleted: [],
      other: ['link'],
    });
  });

  test('a moved submodule pointer counts, as `other`', async () => {
    const root = await repo();
    const first = await git(root, 'rev-parse', 'HEAD');
    await mkdir(join(root, 'sub'));
    await git(
      root,
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${first},sub`,
    );
    await git(root, 'commit', '-q', '-m', 'submodule');
    await writeFile(join(root, 'a.txt'), 'changed\n');
    await git(root, 'commit', '-q', '-am', 'second');
    const second = await git(root, 'rev-parse', 'HEAD');
    await git(root, 'update-index', '--cacheinfo', `160000,${second},sub`);
    await git(root, 'commit', '-q', '-m', 'move submodule');
    expect((await changedFiles(root, 'HEAD~1', {})).other).toEqual(['sub']);
  });
});
