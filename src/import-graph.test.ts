import { afterAll, describe, expect, test } from 'bun:test';
import { buildImportGraph, moduleRequests } from './import-graph.ts';
import { fixtureRepo, removeFixtures } from './quality/test-repo.ts';

afterAll(removeFixtures);

describe('moduleRequests', () => {
  test('reads import-equals with a require literal, plain or exported', () => {
    expect(
      moduleRequests(
        'a.ts',
        "import a = require('./a');\nexport import b = require('./b');\nimport c = Name.Space;\n",
      ),
    ).toEqual({ specifiers: ['./a', './b'], opaque: false });
  });
});

describe('buildImportGraph', () => {
  test('lists the specifiers that resolve nowhere, not those outside the repo', async () => {
    const repo = await fixtureRepo('lf-graph-', {
      'src/a.ts':
        "import { gone } from './gone.ts';\nimport { join } from 'node:path';\nexport const a = [gone, join];\n",
      'src/b.ts': "import x = require('./a');\nexport const b = x;\n",
    });
    const graph = await buildImportGraph(repo.root);
    expect(graph.unresolved).toEqual([
      { file: 'src/a.ts', specifier: './gone.ts' },
    ]);
    expect(graph.importersOf(['src/a.ts'])).toEqual(['src/b.ts']);
  });
});
