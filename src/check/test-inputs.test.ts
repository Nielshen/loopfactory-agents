import { describe, expect, test } from 'bun:test';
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
});
