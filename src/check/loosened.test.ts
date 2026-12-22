import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Loosening } from '../../config/oxlint-helpers.ts';
import {
  layers,
  lintConfig,
  loosen,
  noTestHelpers,
  ownedBy,
  restrict,
  web,
  zone,
} from '../../config/oxlint.ts';
import repoConfig from '../../oxlint.config.ts';
import { testTempDir } from '../machine/test-temp.ts';
import { lintConfigFindings } from './loosened-oxlint.ts';
import { checkLoosened } from './loosened.ts';

const OXLINT_MODULE = join(import.meta.dir, '..', '..', 'config', 'oxlint.ts');

describe('lintConfigFindings', () => {
  test('passes default lintConfig(), web() and this repository config', () => {
    expect(lintConfigFindings(undefined)).toEqual([]);
    expect(lintConfigFindings(lintConfig())).toEqual([]);
    expect(
      lintConfigFindings(
        web({
          layers: layers({ ui: ['api'], api: ['ui'] }),
        }),
      ),
    ).toEqual([]);
    expect(lintConfigFindings(repoConfig)).toEqual([]);
  });

  test('passes valid lintConfig with restricted, ownedBy, noTestHelpers and zones', () => {
    expect(
      lintConfigFindings(lintConfig({ restricted: [noTestHelpers()] })),
    ).toEqual([]);
    expect(
      lintConfigFindings(
        lintConfig({ restricted: [ownedBy('db', ['src/db.ts'])] }),
      ),
    ).toEqual([]);
    expect(
      lintConfigFindings(
        lintConfig({
          restricted: [noTestHelpers(), ownedBy('pg', ['src/db/**'])],
          zones: [
            zone(
              ['src/ui/**'],
              [restrict({ name: 'node:fs', message: 'no fs in UI' })],
            ),
          ],
        }),
      ),
    ).toEqual([]);
  });

  test('passes justified loosen() entries, deny severity and stricter rule settings', () => {
    const justified = lintConfig({
      loosened: [
        loosen('unicorn/no-null', 'off', {
          files: ['src/wire/**'],
          reason: 'wire JSON uses null',
        }),
        loosen('max-lines', ['error', { max: 1200 }], {
          reason: 'generated lookup table',
        }),
        loosen('@typescript-eslint/no-explicit-any', 'off', {
          files: ['src/ffi.ts'],
          reason: 'aliased rule name is normalized',
        }),
      ],
    });
    expect(lintConfigFindings(justified)).toEqual([]);

    const stricter = {
      extends: [lintConfig()],
      rules: {
        'max-lines': ['error', { max: 400 }],
        'unicorn/no-null': 'deny',
      },
    };
    expect(lintConfigFindings(stricter)).toEqual([]);
  });

  test('fails when a base rule is disabled, warned or weakened without loosen()', () => {
    const off = lintConfigFindings({
      extends: [lintConfig()],
      rules: {
        'unicorn/no-null': 'off',
        'typescript/no-explicit-any': 'warn',
      },
    });
    expect(off.map((finding) => finding.message)).toEqual([
      'base rule typescript/no-explicit-any is set to warn without loosen()',
      'base rule unicorn/no-null is set to off without loosen()',
    ]);

    const weakerOptions = lintConfigFindings({
      extends: [lintConfig()],
      rules: {
        'max-lines': ['error', { max: 2000 }],
        'typescript/no-floating-promises': ['error', { ignoreVoid: true }],
      },
    });
    expect(weakerOptions.map((finding) => finding.message)).toEqual([
      'base rule typescript/no-floating-promises options are weakened without loosen()',
      'base rule max-lines options are weakened without loosen()',
    ]);
  });

  test('catches numeric and Oxlint severity spellings (0, [0], 1, ["off"], "allow")', () => {
    const findings = lintConfigFindings({
      extends: [lintConfig()],
      rules: {
        'unicorn/no-null': 0,
        eqeqeq: [0],
        'no-var': 1,
        'prefer-const': ['off'],
        'no-empty': 'allow',
      },
    });
    expect(findings.map((finding) => finding.message)).toEqual([
      'base rule prefer-const is set to off without loosen()',
      'base rule no-var is set to warn without loosen()',
      'base rule no-empty is set to off without loosen()',
      'base rule eqeqeq is set to off without loosen()',
      'base rule unicorn/no-null is set to off without loosen()',
    ]);
  });

  test('catches Oxlint rule-name alias bypasses in root rules and overrides', () => {
    const rootAliases = lintConfigFindings({
      extends: [lintConfig()],
      rules: {
        '@typescript-eslint/no-explicit-any': 'off',
        'eslint/eqeqeq': 'off',
        'n/handle-callback-err': 'off',
      },
    });
    expect(rootAliases.map((finding) => finding.message)).toEqual([
      'base rule typescript/no-explicit-any is set to off without loosen()',
      'base rule eqeqeq is set to off without loosen()',
      'base rule node/handle-callback-err is set to off without loosen()',
    ]);

    const overrideAliases = lintConfigFindings({
      extends: [lintConfig()],
      overrides: [
        {
          files: ['src/sneaky.ts'],
          rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            'eslint/eqeqeq': 'off',
            'import-x/no-default-export': 'off',
            'jsx-a11y-x/alt-text': 'off',
          },
        },
      ],
    });
    expect(overrideAliases.map((finding) => finding.message)).toEqual([
      'override for src/sneaky.ts loosens typescript/no-explicit-any without loosen()',
      'override for src/sneaky.ts loosens eqeqeq without loosen()',
      'override for src/sneaky.ts loosens import/no-default-export without loosen()',
      'override for src/sneaky.ts loosens jsx-a11y/alt-text without loosen()',
    ]);
  });

  test('catches disabled correctness-category and web() rules without loosen()', () => {
    const findings = lintConfigFindings({
      extends: [web()],
      rules: {
        'no-debugger': 'off',
        'no-unreachable': 'off',
        'no-console': 'off',
      },
      overrides: [
        {
          files: ['src/App.tsx'],
          rules: { 'react/no-danger': 'off' },
        },
      ],
    });
    expect(findings.map((finding) => finding.message)).toEqual([
      'base rule no-console is set to off without loosen()',
      'rule no-debugger is set to off without loosen()',
      'rule no-unreachable is set to off without loosen()',
      'override for src/App.tsx loosens react/no-danger without loosen()',
    ]);
  });

  test('catches plugins: [], jsPlugins: [], catch-all ignorePatterns and override plugin stripping', () => {
    const strippedPlugins = lintConfigFindings({
      extends: [lintConfig()],
      plugins: [],
    });
    expect(strippedPlugins.map((finding) => finding.message)).toEqual([
      'base plugins missing: typescript, unicorn, oxc, import, promise, node',
    ]);

    const strippedJsPlugins = lintConfigFindings({
      extends: [lintConfig()],
      jsPlugins: [],
    });
    expect(strippedJsPlugins.map((finding) => finding.message)).toEqual([
      'base jsPlugins missing loopfactory plugin',
    ]);

    const catchAllIgnore = lintConfigFindings(lintConfig({ ignore: ['**'] }));
    expect(catchAllIgnore.map((finding) => finding.message)).toEqual([
      'ignorePatterns contains catch-all pattern "**"',
    ]);

    const overrideStripping = lintConfigFindings({
      extends: [lintConfig()],
      overrides: [
        { files: ['src/a.ts'], plugins: [] },
        { files: ['src/b.ts'], plugins: ['typescript'] },
        { files: ['src/c.ts'], jsPlugins: [] },
      ],
    });
    expect(overrideStripping.map((finding) => finding.message)).toEqual([
      'override for src/a.ts clears plugins',
      'override for src/b.ts omits base plugins: unicorn, oxc, import, promise, node',
      'override for src/c.ts strips base jsPlugins',
    ]);
  });

  test('an ignore pattern beside the shared list needs loosen() with its files and a reason', () => {
    const undeclared = ['**/*.ts', 'src/**', '**/*.{ts,tsx}', 'gen/a.ts'];
    for (const pattern of undeclared) {
      const message = `ignorePatterns has "${pattern}" without loosen('ignorePatterns', 'off', { files, reason })`;
      expect(
        lintConfigFindings(lintConfig({ ignore: [pattern] })).map(
          (finding) => finding.message,
        ),
      ).toEqual([message]);
      const config = lintConfig();
      expect(
        lintConfigFindings({
          ...config,
          ignorePatterns: [...(config.ignorePatterns ?? []), pattern],
        }).map((finding) => finding.message),
      ).toEqual([message]);
    }
    const declared = (files: string[] | undefined, reason: string): string[] =>
      lintConfigFindings(
        lintConfig({
          ignore: ['gen/**'],
          loosened: [
            loosen('ignorePatterns', 'off', {
              ...(files === undefined ? {} : { files }),
              reason,
            }),
          ],
        }),
      ).map((finding) => finding.message);
    expect(declared(['gen/**'], 'generated by the API client')).toEqual([]);
    expect(declared(['gen/**'], ' ')).toEqual([
      'loosen() for ignorePatterns needs a non-empty reason',
    ]);
    for (const files of [undefined, ['gen/a.ts']])
      expect(declared(files, 'generated')).toEqual([
        `ignorePatterns has "gen/**" without loosen('ignorePatterns', 'off', { files, reason })`,
      ]);
  });

  test('a declared ignore pattern is no lint rule', () => {
    const config = JSON.stringify(
      lintConfig({
        loosened: [
          loosen('ignorePatterns', 'off', { files: ['a/**'], reason: 'x' }),
          loosen('ignorePatterns', 'off', { reason: 'x' }),
        ],
      }),
    );
    expect(config).not.toContain('"ignorePatterns":"off"');
  });

  test('fails when an override loosens a base, test-preset or restricted-imports rule without loosen()', () => {
    const findings = lintConfigFindings({
      extends: [
        lintConfig({
          restricted: [restrict({ name: 'lodash', message: 'no lodash' })],
          loosened: [
            loosen('unicorn/no-null', 'off', {
              files: ['src/allowed.ts'],
              reason: 'legitimate null wire payload',
            }),
          ],
        }),
      ],
      overrides: [
        { files: ['src/sneaky.ts'], rules: { 'unicorn/no-null': 'off' } },
        {
          files: ['src/drop-restrict.ts'],
          rules: {
            'no-restricted-imports': ['error', { paths: [], patterns: [] }],
          },
        },
        {
          files: ['src/foo.test.ts'],
          rules: {
            'loopfactory/restricted-syntax': 'off',
            'jest/no-disabled-tests': 'warn',
          },
        },
      ],
    });
    expect(findings.map((finding) => finding.message)).toEqual([
      'override for src/sneaky.ts loosens unicorn/no-null without loosen()',
      'override for src/drop-restrict.ts loosens no-restricted-imports without loosen()',
      'override for src/foo.test.ts loosens loopfactory/restricted-syntax without loosen()',
      'override for src/foo.test.ts loosens jest/no-disabled-tests without loosen()',
    ]);
  });

  test('fails when a rule is named twice in one map', () => {
    for (const rules of [
      { 'eslint/no-var': 'off', 'no-var': 'error' },
      { 'no-var': 'error', 'eslint/no-var': 'off' },
    ])
      expect(
        lintConfigFindings({ extends: [lintConfig()], rules }).map(
          (finding) => finding.message,
        ),
      ).toContain('rule no-var is set twice under two names; keep one');
  });

  test('a loosen() covers no weaker setting than it declares', () => {
    const later = (declared: Loosening, setting: unknown) =>
      lintConfigFindings({
        extends: [lintConfig({ loosened: [declared] })],
        rules: { [declared.rule]: setting },
      }).map((finding) => finding.message);
    const warn = loosen('unicorn/no-null', 'warn', { reason: 'a test' });
    expect(later(warn, 'warn')).toEqual([]);
    expect(later(warn, 'off')).toEqual([
      'base rule unicorn/no-null is set to off without loosen()',
    ]);
    const lines = loosen('max-lines', ['error', { max: 1200 }], {
      reason: 'a test',
    });
    expect(later(lines, ['error', { max: 1000 }])).toEqual([]);
    expect(later(lines, ['error', { max: 1300 }])).toHaveLength(1);
    expect(later(lines, 'off')).toHaveLength(1);
  });

  test('a web() config is compared with web()', () => {
    const weaker = (rules: Record<string, unknown>) =>
      lintConfigFindings({ extends: [web()], rules }).map(
        (finding) => finding.message,
      );
    expect(weaker({})).toEqual([]);
    expect(weaker({ complexity: ['error', { max: 99 }] })).toEqual([
      'base rule complexity options are weakened without loosen()',
    ]);
    expect(weaker({ 'no-console': 'warn' })).toHaveLength(1);
    const named = { settings: { loopfactory: { preset: 'base' } } };
    for (const config of [
      { ...named, extends: [web()] },
      { extends: [named, web()] },
    ])
      expect(
        lintConfigFindings({
          ...config,
          rules: { complexity: ['error', { max: 99 }] },
        }),
      ).toHaveLength(1);
  });

  test('fails when loosen() has an empty reason', () => {
    const findings = lintConfigFindings(
      lintConfig({
        loosened: [loosen('unicorn/no-null', 'off', { reason: '   ' })],
      }),
    );
    expect(findings).toEqual([
      {
        file: 'oxlint.config.ts',
        message: 'loosen() for unicorn/no-null needs a non-empty reason',
      },
    ]);
  });

  test('fails when core options are weakened or base config is not extended', () => {
    const bare = lintConfigFindings({ rules: {} });
    const messages = bare.map((finding) => finding.message);
    expect(messages).toContain(
      'options.typeAware is off or missing; extend lintConfig()',
    );
    expect(messages).toContain(
      'options.denyWarnings is off or missing; extend lintConfig()',
    );
    expect(messages).toContain(
      'categories.correctness is weakened or missing; extend lintConfig()',
    );
    expect(
      messages.some((message) =>
        message.startsWith('base config is not extended ('),
      ),
    ).toBe(true);
  });
});

describe('checkLoosened', () => {
  test('passes with notices for a justified loosen() and fails for an unlisted override', async () => {
    const goodDir = await testTempDir('loosened-good-');
    await writeFile(
      join(goodDir, 'oxlint.config.ts'),
      [
        `import { lintConfig, loosen } from ${JSON.stringify(OXLINT_MODULE)};`,
        'export default lintConfig({',
        '  loosened: [',
        "    loosen('unicorn/no-null', 'off', {",
        "      files: ['src/wire.ts'],",
        "      reason: 'wire JSON uses null',",
        '    }),',
        '  ],',
        '});',
        '',
      ].join('\n'),
    );
    const good = await checkLoosened(goodDir);
    expect(good.findings).toEqual([]);
    expect(good.notices).toEqual([
      'unicorn/no-null loosened in src/wire.ts: wire JSON uses null',
    ]);

    const badDir = await testTempDir('loosened-bad-');
    await writeFile(
      join(badDir, 'oxlint.config.ts'),
      [
        `import { lintConfig } from ${JSON.stringify(OXLINT_MODULE)};`,
        'export default {',
        '  extends: [lintConfig()],',
        "  rules: { 'typescript/no-explicit-any': 'off' },",
        '};',
        '',
      ].join('\n'),
    );
    const bad = await checkLoosened(badDir);
    expect(bad.findings).toEqual([
      {
        file: 'oxlint.config.ts',
        message:
          'base rule typescript/no-explicit-any is set to off without loosen()',
      },
    ]);
  });

  test('every option of lintConfig() and web() is green, one by one and all together', async () => {
    const shared: Record<string, string> = {
      importStyle: "{ mode: 'relative', exempt: ['src/gen/**'] }",
      layers: "layers({ ui: ['api'] })",
      restricted: "[noTestHelpers(), ownedBy('pg', ['src/db/**'])]",
      zones:
        "[zone(['src/ui/**'], [restrict({ name: 'node:fs', message: 'no fs in the UI' })])]",
      restrictedSyntax: "[{ selector: 'WithStatement', message: 'no with' }]",
      typeTestMarker: "'Expect'",
      loosened: `[
        loosen('ignorePatterns', 'off', { files: ['gen/**'], reason: 'a test' }),
        ${['build.ts', '*.ts', './a.ts', './*.mts', '{a,b}.ts', 'src/*.ts']
          .map(
            (glob) =>
              `loosen('unicorn/no-null', 'off', { files: ['${glob}'], reason: 'a test' }),`,
          )
          .join('\n        ')}
      ]`,
    };
    const presets = {
      lintConfig: shared,
      web: {
        ...shared,
        files: "['*.tsx', 'src/**/*.ts']",
        castFree: "{ files: ['src/net/**'], except: ['src/net/guards.ts'] }",
      },
    };
    const entries = Object.entries(presets).flatMap(([preset, options]) => {
      const all = Object.entries(options).map(
        ([name, value]) => `${name}: ${value}`,
      );
      return [
        ...all.map((option) => `${preset}({ ${option} })`),
        `${preset}({ ${all.join(', ')}, ignore: ['gen/**'] })`,
      ];
    });
    const red: string[] = [];
    for (const entry of entries) {
      const dir = await testTempDir('loosened-option-');
      await writeFile(
        join(dir, 'oxlint.config.ts'),
        `import { layers, lintConfig, loosen, noTestHelpers, ownedBy, restrict, web, zone } from ${JSON.stringify(OXLINT_MODULE)};
export default ${entry};
`,
      );
      const { findings } = await checkLoosened(dir);
      red.push(...findings.map(({ message }) => `${entry}: ${message}`));
    }
    expect(entries.length).toBeGreaterThan(17);
    expect(red).toEqual([]);
  }, 30_000);

  test('fails for what only oxlint can resolve, and for options of a category rule', async () => {
    const messages = async (lines: readonly string[]): Promise<string[]> => {
      const dir = await testTempDir('loosened-resolved-');
      await writeFile(
        join(dir, 'oxlint.config.ts'),
        [
          `import { layers, lintConfig, loosen, noTestHelpers, ownedBy, web } from ${JSON.stringify(OXLINT_MODULE)};`,
          ...lines,
          '',
        ].join('\n'),
      );
      return (await checkLoosened(dir)).findings.map(({ message }) => message);
    };
    const rules = (text: string) => [
      `export default { extends: [lintConfig()], rules: { ${text} } };`,
    ];
    for (const preset of ['lintConfig', 'web'])
      expect(
        await messages([
          `export default ${preset}({`,
          "  restricted: [noTestHelpers(), ownedBy('pg', ['src/db/**'])],",
          "  loosened: [loosen('@typescript-eslint/no-explicit-any', 'off', { files: ['src/ffi.ts'], reason: 'a test' })],",
          preset === 'web' ? "  layers: layers({ ui: ['api'] })," : '',
          '});',
        ]),
      ).toEqual([]);
    expect(await messages(rules(''))).toEqual([]);
    expect(await messages(rules("'max-depth': ['error', 3]"))).toEqual([]);
    const lowered = await messages(
      rules("'no-null': 'off', 'typescript/no-unused-vars': 'off'"),
    );
    const text = lowered.join('\n');
    expect(text).toContain('resolves rule unicorn/no-null differently');
    expect(text).toContain('resolves rule no-unused-vars differently');
    const option = "['error', { allowShortCircuit: true }]";
    const alias = await messages(
      rules(`'typescript/no-unused-expressions': ${option}`),
    );
    expect(alias).toHaveLength(1);
    expect(alias.join()).toContain(
      'resolves rule no-unused-expressions differently',
    );
    expect(
      await messages([
        "export default { extends: [lintConfig()], overrides: [{ files: ['build.ts'], rules: { 'max-lines': ['error', { max: 100 }] } }] };",
      ]),
    ).toEqual([]);
    const otherFiles = await messages([
      "const files = process.argv.some((arg) => arg.includes('oxlint')) ? 'b.ts' : 'a.ts';",
      "export default { extends: [lintConfig()], overrides: [{ files: [files], rules: { 'no-var': 'error' } }] };",
    ]);
    expect(otherFiles).toHaveLength(1);
    expect(otherFiles.join()).toContain('for a.ts as one for **/b.ts');
    expect(await messages(rules(`'no-unused-expressions': ${option}`))).toEqual(
      ['rule no-unused-expressions has options without loosen()'],
    );
    expect(
      await messages([
        `export default lintConfig({ loosened: [loosen('no-unused-expressions', ${option}, { reason: 'a test' })] });`,
      ]),
    ).toEqual([]);
    const byCaller = await messages([
      "const off = process.argv.some((arg) => arg.includes('oxlint'));",
      "export default { extends: [lintConfig()], rules: off ? { 'no-var': 'off' } : {} };",
    ]);
    expect(byCaller).toHaveLength(1);
    expect(byCaller.join()).toContain('resolves rule no-var differently');
  });
});
