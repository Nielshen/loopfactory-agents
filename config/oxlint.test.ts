import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';
import { exec, isRecord, toolBin, tsgolintPath } from '../src/check/shared.ts';
import { verifyLintConfig } from '../src/lint-rules/config-test.ts';
import plugin from '../src/lint-rules/index.ts';
import { BOUNDARY_RULES, web } from './oxlint.ts';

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

const WEB_TSCONFIG = fileURLToPath(
  new URL('tsconfig.web.json', import.meta.url),
);

/**
 * One fixture per rule of `web()` and per base addition: each file must
 * report exactly the watched codes listed, so a clean file (`[]`) proves an
 * exception holds.
 */
const WEB_FIXTURES: Record<string, { text: string; codes: string[] }> = {
  'src/in-ban.ts': {
    text: "export function has(value: object): boolean {\n  return 'constructor' in value;\n}\n",
    codes: ['loopfactory(restricted-syntax)'],
  },
  'src/in-ban.test.ts': {
    text: "export function has(value: object): boolean {\n  return 'constructor' in value;\n}\n",
    codes: ['loopfactory(restricted-syntax)'],
  },
  'src/brand-check.ts': {
    text: 'export class Box {\n  #id = 1;\n\n  static is(value: object): boolean {\n    return #id in value;\n  }\n\n  get id(): number {\n    return this.#id;\n  }\n}\n',
    codes: [],
  },
  'src/for-in.ts': {
    text: 'export function keys(o: Record<string, number>): string[] {\n  const out: string[] = [];\n  for (const k in o) out.push(k);\n  return out;\n}\n',
    codes: ['eslint(guard-for-in)'],
  },
  'src/for-in-array.ts': {
    text: 'export function keys(list: number[]): string[] {\n  const out: string[] = [];\n  for (const i in list) {\n    if (Object.hasOwn(list, i)) out.push(i);\n  }\n  return out;\n}\n',
    codes: ['typescript(no-for-in-array)'],
  },
  'src/console.ts': {
    text: "export function log(): void {\n  console.info('x');\n}\n",
    codes: ['eslint(no-console)'],
  },
  'src/globals.ts': {
    text: 'export function label(): string {\n  return name;\n}\n',
    codes: ['eslint(no-restricted-globals)'],
  },
  'src/inner-html.ts': {
    text: 'export function show(node: HTMLElement, text: string): void {\n  node.innerHTML = text;\n}\n',
    codes: ['eslint(no-restricted-properties)'],
  },
  'src/document-write.ts': {
    text: 'export function show(text: string): void {\n  document.writeln(text);\n}\n',
    codes: ['eslint(no-restricted-properties)'],
  },
  'src/truthy-number.ts': {
    text: 'export function any(count: number): boolean {\n  return count ? true : false;\n}\n',
    codes: ['typescript(strict-boolean-expressions)'],
  },
  'src/truthy-string.ts': {
    text: "export function shown(text: string): string {\n  if (text) return text;\n  return '-';\n}\n",
    codes: ['typescript(strict-boolean-expressions)'],
  },
  'src/truthy-object.ts': {
    text: 'export function size(box: { n: number } | undefined): number {\n  if (box) return box.n;\n  return 0;\n}\n',
    codes: ['typescript(strict-boolean-expressions)'],
  },
  'src/boolean-compare.ts': {
    text: 'export function yes(flag: boolean): boolean {\n  return flag === true;\n}\n',
    codes: ['typescript(no-unnecessary-boolean-literal-compare)'],
  },
  'src/nullish.ts': {
    text: "export function pick(text: string | undefined): string {\n  return text || 'none';\n}\n",
    codes: [
      'typescript(prefer-nullish-coalescing)',
      'typescript(strict-boolean-expressions)',
    ],
  },
  'src/void-expression.ts': {
    text: "export const run = (): void => tick();\n\nexport function shown(): string {\n  return String(tick());\n}\n\nfunction tick(): void {\n  globalThis.dispatchEvent(new Event('tick'));\n}\n",
    codes: ['typescript(no-confusing-void-expression)'],
  },
  'src/void-operator.ts': {
    text: "export function run(): void {\n  void tick();\n}\n\nfunction tick(): void {\n  globalThis.dispatchEvent(new Event('tick'));\n}\n",
    codes: [
      'typescript(no-confusing-void-expression)',
      'typescript(no-meaningless-void-operator)',
    ],
  },
  'src/unbound.ts': {
    text: 'class Counter {\n  n = 0;\n\n  inc(): number {\n    this.n += 1;\n    return this.n;\n  }\n}\n\nexport const inc = new Counter().inc;\n',
    codes: ['typescript(unbound-method)'],
  },
  'src/promise-async.ts': {
    text: 'export function later(): Promise<number> {\n  return Promise.resolve(1);\n}\n',
    codes: ['typescript(promise-function-async)'],
  },
  'src/depth.ts': {
    text: 'export function deep(a: boolean, b: boolean, c: boolean, d: boolean): number {\n  if (a) {\n    if (b) {\n      if (c) {\n        if (d) return 1;\n      }\n    }\n  }\n  return 0;\n}\n',
    codes: ['eslint(max-depth)'],
  },
  'src/params.ts': {
    text: 'export function sum(a: number, b: number, c: number, d: number, e: number): number {\n  return a + b + c + d + e;\n}\n',
    codes: ['eslint(max-params)'],
  },
  'src/long.ts': {
    text: `export function long(): number {\n  let total = 0;\n${'  total += 1;\n'.repeat(80)}  return total;\n}\n`,
    codes: ['eslint(max-lines-per-function)'],
  },
  'src/long.test.ts': {
    text: `export function long(): number {\n  let total = 0;\n${'  total += 1;\n'.repeat(80)}  return total;\n}\n`,
    codes: [],
  },
  'src/complex.ts': {
    text: `export function branch(x: number): number {\n${Array.from({ length: 12 }, (_, i) => `  if (x === ${i}) return ${i};\n`).join('')}  return -1;\n}\n`,
    codes: ['eslint(complexity)'],
  },
  'src/index-signature.ts': {
    text: "export function get(counts: Record<string, number>): number | undefined {\n  return counts['a'];\n}\n",
    codes: [],
  },
  'src/api/client.ts': {
    text: 'export function parse(text: string): { a: number } {\n  return JSON.parse(text) as { a: number };\n}\n',
    codes: ['typescript(consistent-type-assertions)'],
  },
  'src/api/client.test.ts': {
    text: 'export function parse(text: string): { a: number } {\n  return JSON.parse(text) as { a: number };\n}\n',
    codes: [],
  },
  'src/api/guards.ts': {
    text: 'export function parse(text: string): { a: number } {\n  return JSON.parse(text) as { a: number };\n}\n',
    codes: [],
  },
  'src/ui/use-tick.ts': {
    text: "import { useEffect } from 'react';\n\nexport function useTick(delay: number): void {\n  useEffect(() => {\n    globalThis.setTimeout(() => delay, delay);\n  }, []);\n}\n",
    codes: ['react-hooks(exhaustive-deps)'],
  },
  'src/ui/keys.tsx': {
    text: 'export function Keys({ items }: { readonly items: readonly string[] }): unknown {\n  return <ul>{items.map((item) => <li>{item}</li>)}</ul>;\n}\n',
    codes: ['react(jsx-key)'],
  },
  'src/ui/index-key.tsx': {
    text: 'export function Rows({ items }: { readonly items: readonly string[] }): unknown {\n  return <ul>{items.map((item, at) => <li key={at}>{item}</li>)}</ul>;\n}\n',
    codes: ['react(no-array-index-key)'],
  },
  'src/ui/button.tsx': {
    text: 'export function Go(): unknown {\n  return <button>go</button>;\n}\n',
    codes: ['react(button-has-type)'],
  },
  'src/ui/fragment.tsx': {
    text: 'export function One(): unknown {\n  return (\n    <>\n      <p>one</p>\n    </>\n  );\n}\n',
    codes: ['react(jsx-no-useless-fragment)'],
  },
  'src/ui/children.tsx': {
    text: 'export function Box(): unknown {\n  return <section children="x" />;\n}\n',
    codes: ['react(no-children-prop)'],
  },
  'src/ui/image.tsx': {
    text: 'export function Logo(): unknown {\n  return <img src="logo.png" />;\n}\n',
    codes: ['jsx-a11y(alt-text)'],
  },
  'src/ui/anchor.tsx': {
    text: 'export function Top(): unknown {\n  return <a href="#">top</a>;\n}\n',
    codes: ['jsx-a11y(anchor-is-valid)'],
  },
  'src/ui/focus.tsx': {
    text: 'export function Field(): unknown {\n  return <input aria-label="name" autoFocus />;\n}\n',
    codes: ['jsx-a11y(no-autofocus)'],
  },
  'src/ui/click.tsx': {
    text: 'export function Card({ open }: { readonly open: () => void }): unknown {\n  return <div onClick={open}>card</div>;\n}\n',
    codes: [
      'jsx-a11y(click-events-have-key-events)',
      'jsx-a11y(no-static-element-interactions)',
    ],
  },
  'src/ui/label.tsx': {
    text: 'export function Name(): unknown {\n  return <label>Name</label>;\n}\n',
    codes: ['jsx-a11y(label-has-associated-control)'],
  },
  'src/ui/status.tsx': {
    text: 'export function Saved(): unknown {\n  return <div role="status">saved</div>;\n}\n',
    codes: [],
  },
};

/** Codes a fixture must not report unless listed: the exceptions the clean fixtures prove. */
const ALSO_WATCHED = [
  'typescript(dot-notation)',
  'jsx-a11y(prefer-tag-over-role)',
];

/** The rule names of a config and its overrides, through `extends`. */
function ruleNames(config: unknown): string[] {
  if (!isRecord(config)) return [];
  const overrides: unknown[] = Array.isArray(config.overrides)
    ? config.overrides
    : [];
  const own = [config, ...overrides].flatMap((part) =>
    isRecord(part) && isRecord(part.rules) ? Object.keys(part.rules) : [],
  );
  const inherited = Array.isArray(config.extends)
    ? config.extends.flatMap((parent: unknown) => ruleNames(parent))
    : [];
  return [...new Set([...inherited, ...own])];
}

/** The rule names the pinned Oxlint registers, spelled as a config spells them. */
async function registeredRules(): Promise<Set<string>> {
  const result = await exec(
    [process.execPath, toolBin('oxlint', 'oxlint'), '--rules', '--format=json'],
    { cwd: dirname(EXPORT) },
  );
  const listed: unknown = JSON.parse(result.stdout);
  const names = (Array.isArray(listed) ? listed : []).flatMap((rule: unknown) =>
    isRecord(rule) &&
    typeof rule.scope === 'string' &&
    typeof rule.value === 'string'
      ? [
          rule.scope === 'eslint'
            ? rule.value
            : `${rule.scope.replaceAll('_', '-')}/${rule.value}`,
        ]
      : [],
  );
  const own = Object.keys(plugin.rules).map((rule) => `loopfactory/${rule}`);
  return new Set([...names, ...own]);
}

/** Rule keys that appear in more than one rule map of `config/oxlint.ts`, beside the deliberate replacements. */
function listedTwice(source: string, replaced: readonly string[]): string[] {
  const { program } = parseSync('oxlint.ts', source);
  const seen = new Map<string, number>();
  for (const statement of program.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const declaration of statement.declarations) {
      const annotation = declaration.id.typeAnnotation?.typeAnnotation;
      const isRuleMap =
        annotation?.type === 'TSTypeReference' &&
        annotation.typeName.type === 'Identifier' &&
        annotation.typeName.name === 'DummyRuleMap';
      if (!isRuleMap || declaration.init?.type !== 'ObjectExpression') continue;
      for (const property of declaration.init.properties) {
        if (property.type !== 'Property') continue;
        const key =
          property.key.type === 'Identifier'
            ? property.key.name
            : property.key.type === 'Literal'
              ? String(property.key.value)
              : '';
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    }
  }
  return [...seen]
    .filter(([key, count]) => count > 1 && !replaced.includes(key))
    .map(([key]) => key);
}

/**
 * Lints the fixtures at `paths` in a web project whose config is
 * `configBody`; returns the watched codes each file reports.
 */
async function lintWeb(
  configBody: string,
  paths: readonly string[],
): Promise<Record<string, string[]>> {
  const root = await productWith(
    configBody,
    Object.fromEntries(
      paths.map((path) => [path, WEB_FIXTURES[path]?.text ?? '']),
    ),
  );
  try {
    await writeFile(
      join(root, 'tsconfig.json'),
      JSON.stringify({ extends: WEB_TSCONFIG, include: ['src'] }),
    );
    const result = await exec(
      [process.execPath, toolBin('oxlint', 'oxlint'), '--format=json'],
      {
        cwd: root,
        env: { ...process.env, OXLINT_TSGOLINT_PATH: tsgolintPath() },
      },
    );
    const parsed: unknown = JSON.parse(result.stdout);
    const diagnostics =
      isRecord(parsed) && Array.isArray(parsed.diagnostics)
        ? parsed.diagnostics.filter(isRecord)
        : [];
    const watched = new Set([
      ...Object.values(WEB_FIXTURES).flatMap(({ codes }) => codes),
      ...ALSO_WATCHED,
    ]);
    return Object.fromEntries(
      paths.map((path) => [
        path,
        [
          ...new Set(
            diagnostics
              .filter((diagnostic) => diagnostic.filename === path)
              .map((diagnostic) => String(diagnostic.code))
              .filter((code) => watched.has(code)),
          ),
        ].toSorted(),
      ]),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

describe('the web preset', () => {
  test('every rule name exists in the pinned Oxlint and none is listed twice', async () => {
    const known = await registeredRules();
    const used = ruleNames(web());
    expect(used.filter((rule) => !known.has(rule))).toEqual([]);
    expect(used).toContain('jsx-a11y/alt-text');
    expect(used).toContain('typescript/strict-boolean-expressions');
    expect(BOUNDARY_RULES.filter((rule) => !known.has(rule))).toEqual([]);
    const source = await Bun.file(EXPORT).text();
    expect(listedTwice(source, ['no-restricted-globals'])).toEqual([]);
  }, 30_000);

  test('each rule fails its fixture, and the exceptions stay clean', async () => {
    const reported = await lintWeb(
      "import { web } from 'EXPORT';\n\nexport default web({ importStyle: 'absolute' });\n",
      Object.keys(WEB_FIXTURES),
    );
    expect(reported).toEqual(
      Object.fromEntries(
        Object.entries(WEB_FIXTURES).map(([path, { codes }]) => [
          path,
          codes.toSorted(),
        ]),
      ),
    );
  }, 60_000);

  test('a loosening without files reaches a rule that a web override sets, and keeps an exemption', async () => {
    const config = `import { loosen, web } from 'EXPORT';

export default web({
  loosened: [
    loosen('react/button-has-type', 'off', { reason: 'a test' }),
    loosen('max-lines-per-function', ['error', { max: 40 }], { reason: 'a test' }),
  ],
});
`;
    expect(
      await lintWeb(config, [
        'src/ui/button.tsx',
        'src/ui/fragment.tsx',
        'src/long.ts',
        'src/long.test.ts',
      ]),
    ).toEqual({
      'src/ui/button.tsx': [],
      'src/ui/fragment.tsx': ['react(jsx-no-useless-fragment)'],
      'src/long.ts': ['eslint(max-lines-per-function)'],
      'src/long.test.ts': [],
    });
  }, 60_000);

  test('the config test passes a web project', async () => {
    const root = await productWith(
      "import { noTestHelpers, web } from 'EXPORT';\n\nexport default web({ restricted: [noTestHelpers()] });\n",
      {},
    );
    try {
      expect(await verifyLintConfig(join(root, 'oxlint.config.ts'))).toEqual(
        [],
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
