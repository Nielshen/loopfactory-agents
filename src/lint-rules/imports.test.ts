import { describe, expect, test } from 'bun:test';
import { lintFixtures, reportedFiles } from './harness.ts';

describe('loopfactory/normalized-import-paths', () => {
  const files = {
    'src/dots.ts':
      "import { trim } from './io/../text/trim';\nexport { trim };\n",
    'src/slash.ts': 'export * from "./panels/";\n',
    'src/dynamic.ts':
      "export const load = () => import('./a/./b');\nexport { c } from '../x/../src/c';\n",
    'src/valid.ts':
      "import { now } from '../common/time';\nimport { x } from './x';\nimport y from 'yaml';\nexport { now, x, y };\n",
  };

  test('reports long relative specifiers', async () => {
    const run = await lintFixtures({ rule: 'normalized-import-paths', files });
    expect(run.reports.map((report) => [report.file, report.line])).toEqual([
      ['src/dots.ts', 1],
      ['src/dynamic.ts', 1],
      ['src/dynamic.ts', 2],
      ['src/slash.ts', 1],
    ]);
  }, 30_000);

  test('fixes to the shortest form and keeps the quotes', async () => {
    const run = await lintFixtures({
      rule: 'normalized-import-paths',
      files,
      fix: true,
    });
    expect(run.output['src/dots.ts']).toBe(
      "import { trim } from './text/trim';\nexport { trim };\n",
    );
    expect(run.output['src/slash.ts']).toBe('export * from "./panels";\n');
    expect(run.output['src/dynamic.ts']).toBe(
      "export const load = () => import('./a/b');\nexport { c } from '../src/c';\n",
    );
  }, 30_000);
});

describe('loopfactory/local-import-style', () => {
  const absolute = {
    'src/cart/sum.ts':
      "import { clamp } from '../num/clamp';\nexport { clamp };\n",
    'src/main.ts': "import env from '../scripts/env';\nexport { env };\n",
    'src/cart/ok.ts':
      'import { clamp } from \'num/clamp\';\nimport { x } from "./x";\nexport { clamp, x };\n',
    'src/scripts/copy.ts': "import { y } from '../num/y';\nexport { y };\n",
    'scripts/env.ts': "import { z } from '../src/z';\nexport { z };\n",
  };

  test('absolute mode: reports relative imports under the source root', async () => {
    const run = await lintFixtures({
      rule: 'local-import-style',
      options: [{ mode: 'absolute', exempt: ['src/scripts/**'] }],
      files: absolute,
      fix: true,
    });
    expect(reportedFiles(run)).toEqual([
      'src/cart/ok.ts',
      'src/cart/sum.ts',
      'src/main.ts',
    ]);
    expect(run.output['src/cart/sum.ts']).toBe(
      "import { clamp } from 'num/clamp';\nexport { clamp };\n",
    );
    expect(run.output['src/cart/ok.ts']).toContain('from "cart/x"');
    expect(run.output['src/main.ts']).toBe(absolute['src/main.ts']);
  }, 30_000);

  test('relative mode: rewrites bare specifiers that name a local file', async () => {
    const files = {
      'src/geo/area.ts':
        "import { PI2 } from 'geo/consts';\nimport { parse } from 'yaml';\nimport { cpus } from 'node:os';\nimport { a } from '@scope/geo';\nexport { PI2, parse, cpus, a };\n",
      'src/geo/consts.ts': 'export const PI2 = Math.PI * 2;\n',
      'src/main.ts': "export { PI2 } from 'geo/consts';\n",
    };
    const run = await lintFixtures({
      rule: 'local-import-style',
      options: [{ mode: 'relative' }],
      files,
      fix: true,
    });
    expect(reportedFiles(run)).toEqual(['src/geo/area.ts', 'src/main.ts']);
    expect(run.output['src/geo/area.ts']).toStartWith(
      "import { PI2 } from './consts';\n",
    );
    expect(run.output['src/main.ts']).toBe(
      "export { PI2 } from './geo/consts';\n",
    );
  }, 30_000);
});

describe('loopfactory/layer-imports', () => {
  const options = [
    {
      layers: { view: ['sim'], sim: ['view'], common: ['view', 'sim'] },
      packages: { '@game/sim': 'sim' },
    },
  ];

  test('reports imports into a forbidden layer', async () => {
    const run = await lintFixtures({
      rule: 'layer-imports',
      options,
      files: {
        'src/view/Hud.ts':
          "import { step } from 'sim/step';\nimport { units } from 'common/units';\nimport { fmt } from 'simple-format';\nexport { step, units, fmt };\n",
        'src/view/Hud.test.ts':
          "import { step } from '@game/sim';\nexport { step };\n",
        'src/common/units.ts':
          "import { Hud } from 'view/Hud';\nexport const units = Hud;\n",
        'src/other/free.ts':
          "import { step } from 'sim/step';\nexport { step };\n",
        'src/view/relative.ts':
          "import { step } from '../sim/step';\nexport { step };\n",
      },
    });
    expect(run.reports.map((report) => [report.file, report.line])).toEqual([
      ['src/common/units.ts', 1],
      ['src/view/Hud.test.ts', 1],
      ['src/view/Hud.ts', 1],
      ['src/view/relative.ts', 1],
    ]);
    const hud = run.reports.find((report) => report.file === 'src/view/Hud.ts');
    expect(hud?.message).toContain('common');
  }, 30_000);
});

describe('path rules, ambiguous cases', () => {
  test('normalized-import-paths: no fix when a file and a directory index share the name', async () => {
    const source = "import { a } from './x/';\nexport { a };\n";
    const run = await lintFixtures({
      rule: 'normalized-import-paths',
      files: { 'src/amb.ts': source },
      extraFiles: {
        'src/x.ts': 'export const a = 1;\n',
        'src/x/index.ts': 'export const a = 2;\n',
      },
      fix: true,
    });
    expect(run.reports.map((report) => report.file)).toEqual(['src/amb.ts']);
    expect(run.reports[0]?.message).toContain('directory index');
    expect(run.output['src/amb.ts']).toBe(source);
  }, 30_000);

  test('local-import-style relative: .js twins and directory indexes; no fix over a package or built-in', async () => {
    const files = {
      'src/geo/area.ts':
        "import { PI2 } from 'geo/consts.js';\nimport { all } from 'geo';\nexport { PI2, all };\n",
      'src/fs/use.ts': "import { read } from 'fs/read';\nexport { read };\n",
      'src/main.ts': "import { parse } from 'yaml/parse';\nexport { parse };\n",
    };
    const run = await lintFixtures({
      rule: 'local-import-style',
      options: [{ mode: 'relative' }],
      files,
      extraFiles: {
        'src/geo/consts.ts': 'export const PI2 = 6.28;\n',
        'src/geo/index.ts': 'export const all = 1;\n',
        'src/fs/read.ts': 'export const read = 1;\n',
        'src/yaml/parse.ts': 'export const parse = 1;\n',
        'node_modules/yaml/package.json': '{ "name": "yaml" }\n',
      },
      fix: true,
    });
    expect(run.output['src/geo/area.ts']).toBe(
      "import { PI2 } from './consts.js';\nimport { all } from '.';\nexport { PI2, all };\n",
    );
    expect(run.output['src/fs/use.ts']).toBe(files['src/fs/use.ts']);
    expect(run.output['src/main.ts']).toBe(files['src/main.ts']);
    expect(
      run.reports
        .filter((report) => report.message.includes('by hand'))
        .map((report) => report.file),
    ).toEqual(['src/fs/use.ts', 'src/main.ts']);
  }, 30_000);
});
