import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec, toolBin, tsgolintPath } from '../src/check/shared.ts';
import { verifyLintConfig } from '../src/lint-rules/config-test.ts';

const EXPORT = fileURLToPath(new URL('oxlint.ts', import.meta.url));

/** Lints a product whose `oxlint.config.ts` is `configSource`; returns the reported files under `dist/` and `src/`. */
async function lintProduct(configSource: string): Promise<string[]> {
  const root = await mkdtemp(join(tmpdir(), 'oxlint-'));
  await mkdir(join(root, 'dist'));
  await mkdir(join(root, 'src'));
  await writeFile(
    join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true }, include: ['**/*.ts'] }),
  );
  await writeFile(
    join(root, 'oxlint.config.ts'),
    configSource.replace('EXPORT', EXPORT),
  );
  const offending = 'export function f(): void {\n  debugger;\n}\n';
  await writeFile(join(root, 'dist', 'built.ts'), offending);
  await writeFile(join(root, 'src', 'own.ts'), offending);
  const env = { ...process.env, OXLINT_TSGOLINT_PATH: tsgolintPath() };
  const result = await exec(
    [process.execPath, toolBin('oxlint', 'oxlint'), '--format=json'],
    { cwd: root, env },
  );
  const report: unknown = JSON.parse(result.stdout);
  const diagnostics =
    typeof report === 'object' &&
    report !== null &&
    'diagnostics' in report &&
    Array.isArray(report.diagnostics)
      ? report.diagnostics
      : [];
  return [
    ...new Set(
      diagnostics.map((diagnostic: unknown) =>
        typeof diagnostic === 'object' &&
        diagnostic !== null &&
        'filename' in diagnostic
          ? String(diagnostic.filename)
          : '',
      ),
    ),
  ]
    .filter((file) => file.startsWith('dist/') || file.startsWith('src/'))
    .toSorted();
}

describe('the oxlint export', () => {
  test('lintConfig keeps the shared ignore list in a product config', async () => {
    const source =
      "import { lintConfig } from 'EXPORT';\n\nexport default lintConfig();\n";
    expect(await lintProduct(source)).toEqual(['src/own.ts']);
  }, 30_000);

  test('lintConfig adds the product ignore patterns', async () => {
    const source =
      "import { lintConfig } from 'EXPORT';\n\nexport default lintConfig({ ignore: ['src/**'] });\n";
    expect(await lintProduct(source)).toEqual([]);
  }, 30_000);
});

const HELPERS = fileURLToPath(new URL('oxlint.ts', import.meta.url));

/** A product whose config uses every helper; returns its root. */
async function productWith(
  configBody: string,
  files: Record<string, string>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'oxlint-product-'));
  await mkdir(join(root, 'src'));
  await writeFile(
    join(root, 'package.json'),
    '{ "name": "product", "private": true }\n',
  );
  await writeFile(
    join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true }, include: ['**/*.ts'] }),
  );
  await writeFile(
    join(root, 'oxlint.config.ts'),
    configBody.replaceAll('EXPORT', HELPERS),
  );
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const FULL_CONFIG = `import { layers, lintConfig, loosen, noTestHelpers, ownedBy, restrict, useStructuredClone, zone } from 'EXPORT';

export default lintConfig({
  importStyle: 'absolute',
  layers: layers({ ui: ['engine'], engine: ['ui'], shared: ['ui', 'engine'] }),
  restricted: [noTestHelpers(), ...useStructuredClone(), ownedBy('pg', ['src/db/**']), ownedBy('redis', ['src/ui/cache/**'])],
  zones: [zone(['src/ui/**'], [restrict({ name: 'node:fs', message: 'The UI reads no files.' })])],
  loosened: [loosen('unicorn/no-null', 'off', { files: ['src/wire/**'], reason: 'the JSON wire format carries null' })],
});
`;

describe('the helpers and base() options', () => {
  test('the config test passes a product that uses every helper', async () => {
    const root = await productWith(FULL_CONFIG, {});
    try {
      expect(await verifyLintConfig(join(root, 'oxlint.config.ts'))).toEqual(
        [],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('the config test reports an override that drops the base entries', async () => {
    const config = `import { lintConfig, restrict } from 'EXPORT';

const config = lintConfig({ restricted: [restrict({ name: 'lodash', message: 'No lodash.' })] });

export default {
  ...config,
  overrides: [{ files: ['src/legacy/**'], rules: { 'no-restricted-imports': ['error', { paths: [] }] } }],
};
`;
    const root = await productWith(config, {});
    try {
      expect(await verifyLintConfig(join(root, 'oxlint.config.ts'))).toEqual([
        'override for src/legacy/** drops the base entry {"name":"lodash","message":"No lodash."} of no-restricted-imports',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  test('the own rules, zones, owners, test files and the bun:test preset compose in a product', async () => {
    const helper = "import { fake } from 'test-helpers/fake';\n";
    const root = await productWith(FULL_CONFIG, {
      'src/ui/panel.ts':
        "import { readFileSync } from 'node:fs';\n\nexport const panel = readFileSync;\n",
      'src/ui/panel.test.ts': `import { readFileSync } from 'node:fs';\n${helper}\nexport const panel = [readFileSync, fake];\n`,
      'src/ui/cache/store.ts':
        "import { readFileSync } from 'node:fs';\nimport { Redis } from 'redis';\n\nexport const store = [readFileSync, Redis];\n",
      'src/ui/cache/store.test.ts': `import { readFileSync } from 'node:fs';\nimport { Redis } from 'redis';\n${helper}\nexport const store = [readFileSync, Redis, fake];\n`,
      'src/db/pool.ts':
        "import { Pool } from 'pg';\nimport { Redis } from 'redis';\n\nexport const pool = [Pool, Redis];\n",
      'src/db/pool.test.ts': `import { Pool } from 'pg';\n${helper}\nexport const pool = [Pool, fake];\n`,
      'src/engine/use.ts': `${helper}\nexport const use = fake;\n`,
      'src/engine/pick.ts':
        'export function pick(unit: string): number {\n  switch (unit) {\n    default:\n      return 1;\n  }\n}\n',
      'src/engine/pick.test.ts': [
        "import { describe, test } from 'bun:test';",
        '',
        "test.skip('a', () => {});",
        "test.skip.each([1])('b', () => {});",
        "test.each([1]).only('c', () => {});",
        "test['todo']('d');",
        "test.skipIf(true)('e', () => {});",
        "describe.if(false)('f', () => {});",
        "test('g', () => {});",
        '',
      ].join('\n'),
      'src/wire/null.ts': 'export const nothing = null;\n',
    });
    try {
      const result = await exec(
        [process.execPath, toolBin('oxlint', 'oxlint'), '--format=json'],
        {
          cwd: root,
          env: { ...process.env, OXLINT_TSGOLINT_PATH: tsgolintPath() },
        },
      );
      const parsed: unknown = JSON.parse(result.stdout);
      const diagnostics =
        typeof parsed === 'object' &&
        parsed !== null &&
        'diagnostics' in parsed &&
        Array.isArray(parsed.diagnostics)
          ? parsed.diagnostics
          : [];
      const watched = diagnostics
        .map((diagnostic: unknown) => {
          const record =
            typeof diagnostic === 'object' && diagnostic !== null
              ? diagnostic
              : {};
          const code = 'code' in record ? String(record.code) : '';
          const file = 'filename' in record ? String(record.filename) : '';
          const labels =
            'labels' in record && Array.isArray(record.labels)
              ? record.labels
              : [];
          const line =
            /"line":(\d+)/.exec(JSON.stringify(labels[0]))?.[1] ?? '?';
          return `${file}:${line} ${code}`;
        })
        .filter((entry) =>
          /loopfactory|no-restricted-imports|no-null/.test(entry),
        );
      expect(watched.toSorted()).toEqual(
        [
          'src/engine/pick.test.ts:3 loopfactory(restricted-syntax)',
          'src/engine/pick.test.ts:4 loopfactory(restricted-syntax)',
          'src/engine/pick.test.ts:5 loopfactory(restricted-syntax)',
          'src/engine/pick.test.ts:6 loopfactory(restricted-syntax)',
          'src/engine/pick.test.ts:7 loopfactory(restricted-syntax)',
          'src/engine/pick.test.ts:8 loopfactory(restricted-syntax)',
          'src/engine/pick.ts:2 loopfactory(ban-switch)',
          'src/engine/use.ts:1 eslint(no-restricted-imports)',
          'src/ui/cache/store.test.ts:1 eslint(no-restricted-imports)',
          'src/ui/cache/store.ts:1 eslint(no-restricted-imports)',
          'src/ui/panel.test.ts:1 eslint(no-restricted-imports)',
          'src/ui/panel.ts:1 eslint(no-restricted-imports)',
          'src/db/pool.ts:2 eslint(no-restricted-imports)',
        ].toSorted(),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
