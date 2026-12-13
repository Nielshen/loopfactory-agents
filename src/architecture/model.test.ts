import { describe, expect, test } from 'bun:test';
import type { FileChange } from '../quality/git.ts';
import {
  buildChangeModel,
  couplingCandidates,
  rankHotspots,
  renderSection,
} from './model.ts';
import type { CallerRow, FunctionRow, Insights, ModelInput } from './model.ts';
import { layoutOf, parseParts, systemGraph } from './parts.ts';
import type { Workspace } from './parts.ts';

const WORKSPACES: Workspace[] = [
  { dir: 'apps/web', name: '@acme/web', deps: ['@acme/core'] },
  { dir: 'packages/core', name: '@acme/core', deps: [] },
  { dir: 'packages/api', name: '@acme/api', deps: [] },
];
const LAYOUT = layoutOf(
  parseParts({
    parts: [
      { id: 'web', paths: ['apps/web'] },
      { id: 'core', paths: ['packages/core'] },
      { id: 'api', paths: ['packages/api'] },
    ],
  }),
  WORKSPACES,
);

function change(
  path: string,
  status: FileChange['status'] = 'modified',
  added = 1,
  removed = 0,
): FileChange {
  return { path, status, added, removed };
}

function input(overrides: Partial<ModelInput> = {}): ModelInput {
  return {
    layout: LAYOUT,
    system: systemGraph(LAYOUT),
    baseSystem: systemGraph(LAYOUT),
    changes: [],
    imports: new Map(),
    importLines: new Map(),
    ...overrides,
  };
}

function noInsights(): Insights {
  return { units: new Map(), coupling: [], warnings: [] };
}

describe('buildChangeModel', () => {
  test('no diff yields no units, no non-code and nothing touched', () => {
    const model = buildChangeModel(input());
    expect(model.units).toEqual([]);
    expect(model.nonCode).toEqual([]);
    expect(model.touched).toEqual([]);
    expect(renderSection(model, noInsights(), 'origin/main')).toBe(
      '### Architecture\n\nNo changes vs `origin/main`.\n',
    );
  });

  test('an added unit imports what its files import; all of it is new', () => {
    const model = buildChangeModel(
      input({
        changes: [change('apps/web/src/home.ts', 'added', 10)],
        imports: new Map([
          ['apps/web/src/home.ts', ['packages/core/src/index.ts']],
        ]),
      }),
    );
    expect(model.units).toEqual([
      expect.objectContaining({
        unit: { id: 'web__home', label: 'home', owner: 'web' },
        status: 'added',
        imports: ['core'],
        newImports: ['core'],
      }),
    ]);
  });

  test('a moved import is not new; only a genuinely new target is', () => {
    const model = buildChangeModel(
      input({
        changes: [change('apps/web/src/home.ts')],
        importLines: new Map([
          [
            'apps/web/src/home.ts',
            {
              added: [
                "import { a } from '@acme/core';",
                "import { b } from '@acme/api';",
              ],
              removed: ["import { a, c } from '@acme/core';"],
            },
          ],
        ]),
      }),
    );
    expect(model.units[0]?.imports).toEqual(['api', 'core']);
    expect(model.units[0]?.newImports).toEqual(['api']);
  });

  test('a deleted unit has no imports', () => {
    const model = buildChangeModel(
      input({
        changes: [change('apps/web/src/old.ts', 'deleted', 0, 9)],
        imports: new Map([
          ['apps/web/src/old.ts', ['packages/core/src/index.ts']],
        ]),
      }),
    );
    expect(model.units[0]).toMatchObject({
      status: 'deleted',
      imports: [],
      newImports: [],
    });
  });

  test('orders units by part in map order, then size, then label, and folds the rest', () => {
    const changes = [
      change('packages/core/src/a.ts', 'modified', 1),
      change('apps/web/src/b.ts', 'modified', 1),
      change('apps/web/src/a.ts', 'modified', 1),
      change('apps/web/src/big.ts', 'modified', 50),
      change('docs/guide.md'),
      change('assets/logo.png'),
    ];
    const model = buildChangeModel(input({ changes, maxUnitsPerOwner: 2 }));
    expect(model.units.map((unit) => unit.unit.id)).toEqual([
      'web__big',
      'web__a',
      'core__a',
      'docs__docs',
    ]);
    expect(model.hidden).toEqual({ web: 1 });
    expect(model.touched).toEqual(['core', 'docs', 'web']);
    expect(model.nonCode.map((file) => file.path)).toEqual(['assets/logo.png']);
  });

  test('a docs unit lists the parts its text mentions, never as new', () => {
    const model = buildChangeModel(
      input({
        changes: [change('docs/adr/0001.md', 'added')],
        docContents: new Map([
          ['docs/adr/0001.md', 'The web app (apps/web/) uses @acme/core.'],
        ]),
      }),
    );
    expect(model.units[0]).toMatchObject({
      imports: ['core', 'web'],
      newImports: [],
    });
  });

  test('newSystemEdges lists edges missing from the base system', () => {
    const base = layoutOf(
      parseParts({
        parts: [
          { id: 'web', paths: ['apps/web'] },
          { id: 'core', paths: ['packages/core'] },
          { id: 'api', paths: ['packages/api'] },
        ],
      }),
      [
        { dir: 'apps/web', name: '@acme/web', deps: [] },
        ...WORKSPACES.slice(1),
      ],
    );
    const model = buildChangeModel(input({ baseSystem: systemGraph(base) }));
    expect(model.newSystemEdges).toEqual([{ from: 'web', to: 'core' }]);
  });
});

describe('renderSection', () => {
  test('renders one row per unit with blast radius, tests, hotspots and mentions', () => {
    const model = buildChangeModel(
      input({
        changes: [
          change('apps/web/src/home.ts', 'modified', 3, 1),
          change('apps/web/src/plain.ts', 'added', 2),
          change('apps/web/package.json'),
          change('docs/adr/0001.md'),
          change('.github/workflows/ci.yml'),
          change('assets/logo.png', 'added'),
        ],
        docContents: new Map([['docs/adr/0001.md', 'See packages/core/.']]),
      }),
    );
    const insights: Insights = {
      units: new Map([
        [
          'web__home',
          {
            blast: { direct: 2, transitive: 3, depth: 2, risk: 'High' },
            tests: ['apps/web/src/home.test.ts'],
            hotspots: [
              {
                name: 'render|x',
                file: 'apps/web/src/home.ts',
                fanIn: 12,
                complexity: 4,
              },
            ],
          },
        ],
      ]),
      coupling: [
        {
          file: 'apps/web/src/home.ts',
          partner: 'apps/web/src/nav.ts',
          count: 3,
          commits: 4,
          score: 0.75,
        },
      ],
      warnings: ['codebase-memory not found: no hotspots'],
    };
    expect(renderSection(model, insights, 'origin/main').split('\n')).toEqual([
      '### Architecture',
      '',
      'Changed vs `origin/main`: 5 unit(s) in docs, repo, web',
      '',
      '',
      '| Unit | Status | Files | ± | Blast radius | Tests | Hotspots | Mentions |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      '| web / home | modified | 1 | +3 −1 | High (2/3, depth 2) | 1 | renderx (fan-in 12, cx 4) | – |',
      '| web / plain | added | 1 | +2 −0 | – | ⚠ none | – | – |',
      '| web / config | modified | 1 | +1 −0 | – | 0 | – | – |',
      '| repo / ci | modified | 1 | +1 −0 | – | – | – | – |',
      '| docs / adr | modified | 1 | +1 −0 | – | – | – | core |',
      '',
      '**Often changed together, not in this PR:**',
      '',
      '- `apps/web/src/nav.ts` with `apps/web/src/home.ts` (3/4 commits, 0.75)',
      '',
      '<details><summary>Non-code changes (1)</summary>',
      '',
      '- `assets/logo.png` (added)',
      '',
      '</details>',
      '',
      '> ⚠ codebase-memory not found: no hotspots',
    ]);
  });
});

describe('couplingCandidates', () => {
  const noise = Array.from({ length: 31 }, (_, i) => `noise${String(i)}.ts`);

  test('reports frequent partners, ignoring big commits and changed files', () => {
    const commits = [
      ['a.ts', 'p.ts', 'q.ts'],
      ['a.ts', 'p.ts'],
      ['a.ts', 'p.ts', 'q.ts'],
      ['a.ts', 'r.ts'],
      ['a.ts', 'p.ts', ...noise],
    ];
    expect(couplingCandidates(commits, ['a.ts', 'q.ts'])).toEqual([
      { file: 'a.ts', partner: 'p.ts', count: 3, commits: 4, score: 0.75 },
    ]);
  });

  test('applies the default count and score thresholds', () => {
    const commits = [
      ['b.ts', 's.ts', 't.ts'],
      ['b.ts', 's.ts', 't.ts'],
      ['b.ts', 's.ts', 't.ts'],
      ['b.ts', 't.ts'],
      ['b.ts'],
      ['b.ts'],
      ['b.ts'],
      ['c.ts', 'u.ts'],
      ['c.ts', 'u.ts'],
    ];
    // s: 3/7 = 0.43 < 0.5; t: 4/7 = 0.57; u: 2/2 but count 2 < 3.
    expect(couplingCandidates(commits, ['b.ts', 'c.ts'])).toEqual([
      { file: 'b.ts', partner: 't.ts', count: 4, commits: 7, score: 0.57 },
    ]);
  });

  test('honours custom thresholds and rounds scores to two decimals', () => {
    const commits = [
      ['c.ts', 'u.ts'],
      ['c.ts', 'u.ts'],
      ['c.ts'],
      ['c.ts', 'big1.ts', 'big2.ts', 'u.ts'],
    ];
    expect(
      couplingCandidates(commits, ['c.ts'], {
        minCount: 2,
        minScore: 0.6,
        maxCommitSize: 3,
      }),
    ).toEqual([
      { file: 'c.ts', partner: 'u.ts', count: 2, commits: 3, score: 0.67 },
    ]);
  });

  test('keeps commits of exactly maxCommitSize files', () => {
    const thirty = ['d.ts', 'v.ts', ...noise.slice(0, 28)];
    const commits = [thirty, thirty, thirty];
    const result = couplingCandidates(commits, ['d.ts']);
    expect(result).toHaveLength(29);
    expect(result[0]).toMatchObject({
      file: 'd.ts',
      count: 3,
      commits: 3,
      score: 1,
    });
  });

  test('sorts by score, then count, then partner', () => {
    const commits = [
      ['x.ts', 'm1.ts', 'm2.ts'],
      ['x.ts', 'm1.ts', 'm2.ts'],
      ['x.ts', 'm1.ts', 'm2.ts'],
      ['x.ts', 'm1.ts'],
      ['y.ts', 'n1.ts', 'aa.ts'],
      ['y.ts', 'n1.ts', 'aa.ts'],
      ['y.ts', 'n1.ts', 'aa.ts'],
    ];
    expect(couplingCandidates(commits, ['x.ts', 'y.ts'])).toEqual([
      { file: 'x.ts', partner: 'm1.ts', count: 4, commits: 4, score: 1 },
      { file: 'y.ts', partner: 'aa.ts', count: 3, commits: 3, score: 1 },
      { file: 'y.ts', partner: 'n1.ts', count: 3, commits: 3, score: 1 },
      { file: 'x.ts', partner: 'm2.ts', count: 3, commits: 4, score: 0.75 },
    ]);
  });

  test('returns nothing without history', () => {
    expect(couplingCandidates([], ['a.ts'])).toEqual([]);
  });
});

describe('rankHotspots', () => {
  const engine = 'src/engine.ts';
  const list = 'src/list.ts';
  const util = 'src/util.ts';
  const files = (prefix: string, n: number): string[] =>
    Array.from({ length: n }, (_, i) => `src/${prefix}${String(i)}.ts`);
  const importers = new Map<string, Set<string>>([
    [engine, new Set(files('e', 11))],
    [list, new Set(files('l', 10))],
    [util, new Set(files('u', 3))],
  ]);
  const callersOf = (
    name: string,
    file: string,
    callerFiles: string[],
  ): CallerRow[] => callerFiles.map((caller) => ({ name, file, caller }));
  const functions: FunctionRow[] = [
    { name: 'tick', file: engine, complexity: 4 },
    { name: 'hot', file: engine, complexity: 12 },
    { name: 'tiny', file: engine, complexity: 9 },
    { name: 'beta', file: list, complexity: 3 },
    { name: 'alpha', file: list, complexity: 3 },
    { name: 'split', file: util, complexity: 2 },
    { name: 'parse', file: 'src/parse.ts', complexity: 15 },
  ];
  const callers: CallerRow[] = [
    // 11 importers + the defining file itself = fan-in 12.
    ...callersOf('tick', engine, [...files('e', 11), engine]),
    ...callersOf('hot', engine, [...files('e', 11), engine]),
    // Not importers of engine.ts: ignored.
    ...callersOf('tick', engine, files('x', 5)),
    // 9 < 10 and complexity 9 < 10: excluded.
    ...callersOf('tiny', engine, files('e', 9)),
    ...callersOf('alpha', list, files('l', 10)),
    ...callersOf('beta', list, files('l', 10)),
    // A name-matched `split` defined elsewhere, and unrelated callers.
    ...callersOf('split', 'src/other.ts', files('u', 3)),
    ...callersOf('split', util, files('z', 15)),
  ];

  test('counts only callers from the file or its importers', () => {
    expect(rankHotspots(functions, callers, importers)).toEqual([
      { name: 'hot', file: engine, fanIn: 12, complexity: 12 },
      { name: 'tick', file: engine, fanIn: 12, complexity: 4 },
      { name: 'alpha', file: list, fanIn: 10, complexity: 3 },
      { name: 'beta', file: list, fanIn: 10, complexity: 3 },
      {
        name: 'parse',
        file: 'src/parse.ts',
        fanIn: 0,
        complexity: 15,
      },
    ]);
  });

  test('returns nothing below both thresholds', () => {
    expect(
      rankHotspots(
        [{ name: 'split', file: util, complexity: 2 }],
        callersOf('split', util, files('z', 15)),
        importers,
      ),
    ).toEqual([]);
  });
});
