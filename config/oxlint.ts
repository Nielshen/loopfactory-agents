/**
 * The shared Oxlint config, `@nielshen/loopfactory/oxlint` (docs/plan/coding-standards.md, section 4.2; the rule
 * list and its reasons are in docs/specs/lint-rules.md, section 2). A
 * product's whole `oxlint.config.ts`:
 *
 *   import { layers, lintConfig, loosen } from '@nielshen/loopfactory/oxlint';
 *
 *   export default lintConfig({
 *     importStyle: 'absolute',
 *     layers: layers({ ui: ['engine'], engine: ['ui'], shared: ['ui', 'engine'] }),
 *     loosened: [
 *       loosen('unicorn/no-null', 'off', {
 *         files: ['src/wire/**'],
 *         reason: 'the JSON wire format carries null',
 *       }),
 *     ],
 *   });
 *
 * Use `lintConfig`, not a bare `extends: [base()]`: Oxlint does not inherit
 * `ignorePatterns` through `extends`, so the shared ignore list would be lost.
 * Every rule runs at `error`; there is no `warn` level. A base rule is
 * loosened only through `loosen()`, which `check` prints with its reason.
 */
import type {
  DummyRule,
  DummyRuleMap,
  OxlintConfig,
  OxlintOverride,
} from 'oxlint';
import { PLUGIN_PATH } from '../src/lint-rules/plugin-path.ts';
import {
  castFreeOverrides,
  looseningOverrides,
  restrictedImportsRule,
  restrictionOverrides,
} from './oxlint-helpers.ts';
import type {
  CastFreeZone,
  LayerOptions,
  Loosening,
  Restriction,
  Zone,
} from './oxlint-helpers.ts';

export {
  deepImportsOnly,
  layers,
  loosen,
  noTestHelpers,
  ownedBy,
  restrict,
  useNamedImport,
  useStructuredClone,
  useWrapper,
  zone,
} from './oxlint-helpers.ts';

/** The default naming convention of `loopfactory/identifier-case`, to extend in a `loosen()`. */
export { DEFAULT_CONVENTION as NAMING_CONVENTION } from '../src/lint-rules/identifier-case.ts';

/** The shared ignore list of linter and formatter: build output, caches, coverage, reports. */
export const IGNORE_PATTERNS = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/.cache/**',
  '**/*.tsbuildinfo',
  '**/__snapshots__/**',
  '**/reports/**',
  '**/*.sarif',
];

/** Files a tool loads through a default export. */
const CONFIG_FILES = ['**/*.config.ts', '**/*.config.mts', '**/*.config.js'];

/** Test files, for the `tests` preset. */
export const TEST_FILES = [
  '**/*.test.ts',
  '**/*.test.tsx',
  '**/*.spec.ts',
  '**/*.spec.tsx',
];

/** A complete root config: `base()` plus the shared ignore list and the product's own ignores. */
export function lintConfig(options: LintOptions = {}): OxlintConfig {
  return {
    extends: [base(options)],
    ignorePatterns: [...IGNORE_PATTERNS, ...(options.ignore ?? [])],
  };
}

/**
 * Preset `web` (spec 2.12): a complete root config for a browser project,
 * such as a wasm app's `web/`. It is `lintConfig` plus React and `jsx-a11y`,
 * the DOM sinks, the `in` ban, the stricter type-aware picks and the
 * complexity caps. A web project's whole `oxlint.config.ts`:
 *
 *   import { layers, web } from '@nielshen/loopfactory/oxlint';
 *
 *   export default web({
 *     importStyle: 'absolute',
 *     layers: layers({ ui: ['features', 'app'], common: ['ui', 'api'] }),
 *   });
 */
export function web(options: WebOptions = {}): OxlintConfig {
  const syntax = [NO_IN_OPERATOR, ...(options.restrictedSyntax ?? [])];
  return {
    extends: [
      compose({ ...options, restrictedSyntax: syntax }, webAdditions(options)),
    ],
    ignorePatterns: [...IGNORE_PATTERNS, ...(options.ignore ?? [])],
  };
}

/** The base config every repo extends, through `lintConfig`. */
export function base(options: BaseOptions = {}): OxlintConfig {
  return compose(options, { rules: {}, overrides: [] });
}

/**
 * `base()` with a preset's rules and overrides: they come after the base
 * entries and before the loosenings, so `loosen()` reaches a preset rule too.
 */
function compose(options: BaseOptions, preset: Additions): OxlintConfig {
  const restricted = options.restricted ?? [];
  const declared = options.loosened ?? [];
  // An ignore pattern is declared like a loosened rule but is none.
  const loosened = declared.filter(({ rule }) => rule !== 'ignorePatterns');
  const syntax = options.restrictedSyntax ?? [];
  return {
    plugins: ['typescript', 'unicorn', 'oxc', 'import', 'promise', 'node'],
    jsPlugins: [PLUGIN_PATH],
    categories: { correctness: 'error' },
    env: { builtin: true, es2024: true },
    ignorePatterns: IGNORE_PATTERNS,
    options: {
      typeAware: true,
      denyWarnings: true,
      reportUnusedDisableDirectives: 'error',
    },
    settings: {
      loopfactory: {
        ...(preset.name === undefined ? {} : { preset: preset.name }),
        loosened: declared.map(({ rule, setting, files, reason }) => ({
          rule,
          setting,
          reason,
          ...(files === undefined ? {} : { files: [...files] }),
        })),
        restricted: restricted.map((restriction) => ({ ...restriction })),
        zones: (options.zones ?? []).map((zone) => ({
          files: [...zone.files],
          restricted: zone.restricted.map((restriction) => ({
            ...restriction,
          })),
        })),
      },
    },
    rules: {
      ...PROMISE_RULES,
      ...TYPE_RULES,
      ...MODULE_RULES,
      ...ONE_WAY_RULES,
      ...CURRENT_FEATURE_RULES,
      ...SUSPICIOUS_RULES,
      ...UNUSED_RULES,
      ...OFF_ON_PURPOSE,
      ...OWN_RULES,
      ...optionalRules(options),
      ...(restricted.length > 0
        ? { 'no-restricted-imports': restrictedImportsRule(restricted) }
        : {}),
      ...(syntax.length > 0
        ? { 'loopfactory/restricted-syntax': ['error', syntax] }
        : {}),
      ...preset.rules,
      ...Object.fromEntries(
        loosened
          .filter((loosening) => loosening.files === undefined)
          .map((loosening) => [loosening.rule, loosening.setting]),
      ),
    },
    overrides: [
      { files: CONFIG_FILES, rules: { 'import/no-default-export': 'off' } },
      tests(TEST_FILES, syntax),
      ...restrictionOverrides(restricted, options.zones ?? [], TEST_FILES),
      ...preset.overrides,
      ...preset.overrides.flatMap((override) => reloosened(override, loosened)),
      ...looseningOverrides(loosened),
    ],
  };
}

/** The own rules whose options come from the product: import style, layers, type-test marker. */
function optionalRules(options: BaseOptions): DummyRuleMap {
  const rules: Record<string, DummyRule> = {};
  const style = options.importStyle;
  if (style !== undefined)
    rules['loopfactory/local-import-style'] = [
      'error',
      typeof style === 'string' ? { mode: style } : style,
    ];
  if (options.layers !== undefined)
    rules['loopfactory/layer-imports'] = ['error', options.layers];
  if (options.typeTestMarker !== undefined) {
    const marker = { marker: options.typeTestMarker };
    rules['loopfactory/step-down-types'] = ['error', marker];
    rules['loopfactory/type-tests-last'] = ['error', marker];
  }
  return rules;
}

/**
 * A loosening without files of a rule that a preset override sets, repeated
 * on that override's files: the override would set the rule again. It names
 * the override's plugins, since Oxlint ignores a plugin rule in an override
 * that does not name the plugin. An override that switches the rule off
 * (the test-file exemption of `max-lines-per-function`) keeps it off.
 */
function reloosened(
  override: OxlintOverride,
  loosened: readonly Loosening[],
): OxlintOverride[] {
  const set: Record<string, DummyRule | undefined> = override.rules ?? {};
  const rules: Record<string, DummyRule> = {};
  for (const { rule, setting, files } of loosened)
    if (files === undefined && sets(set[rule])) rules[rule] = setting;
  if (Object.keys(rules).length === 0) return [];
  const plugins =
    override.plugins === undefined ? {} : { plugins: override.plugins };
  return [{ files: override.files, ...plugins, rules }];
}

/** Whether an override's setting switches a rule on: present and not `off`. */
function sets(setting: DummyRule | undefined): boolean {
  if (setting === undefined) return false;
  const level = Array.isArray(setting) ? setting[0] : setting;
  return level !== 'off' && level !== 0;
}

/**
 * Preset `tests` (spec 2.8): applied to test files only; on in `base()`. The
 * jest rules match imports from Jest or Vitest, not from `bun:test`, so a
 * disabled or focused test in a `bun:test` file is caught by
 * `loopfactory/restricted-syntax`; `check` also runs the tests with `CI=true`,
 * under which Bun fails a focused test. `syntax` repeats the product's own
 * restricted syntax, which this override would otherwise replace.
 */
export function tests(
  files: readonly string[] = TEST_FILES,
  syntax: readonly SyntaxRestriction[] = [],
): OxlintOverride {
  return {
    files: [...files],
    plugins: ['jest'],
    rules: {
      'jest/consistent-test-it': [
        'error',
        { fn: 'test', withinDescribe: 'test' },
      ],
      'jest/valid-expect': 'error',
      'jest/no-conditional-expect': 'error',
      'jest/no-identical-title': 'error',
      'jest/expect-expect': 'error',
      'jest/no-standalone-expect': 'error',
      'jest/no-focused-tests': 'error',
      'jest/no-disabled-tests': 'error',
      'jest/no-commented-out-tests': 'off',
      'typescript/no-non-null-assertion': 'off',
      'typescript/require-await': 'off',
      'loopfactory/step-down-functions': 'off',
      'loopfactory/restricted-syntax': [
        'error',
        [...DISABLED_TESTS, ...syntax],
      ],
    },
  };
}

/** Test-runner names and the modifiers that disable, condition or focus a test. */
const RUNNERS = '/^(?:test|it|describe)$/';
const MODIFIERS = '/^(?:skip|only|todo|if|skipIf|todoIf)$/';
const DISABLED_MESSAGE =
  'No disabled, conditional or focused test may reach main: remove .skip, .only, .todo, .if or .skipIf.';

/**
 * Disabled, conditional and focused tests in `bun:test` files (spec 2.8): the
 * modifier at any place of the callee chain (`test.skip`, `test.skip.each`,
 * `test.each(…).skip`, `test['skip']`), and the `x`/`f` prefixed runners.
 */
const DISABLED_TESTS: readonly SyntaxRestriction[] = [
  {
    selector: `MemberExpression[object.name=${RUNNERS}][property.name=${MODIFIERS}]`,
    message: DISABLED_MESSAGE,
  },
  {
    selector: `MemberExpression[object.name=${RUNNERS}][computed=true][property.value=${MODIFIERS}]`,
    message: DISABLED_MESSAGE,
  },
  {
    selector: `MemberExpression[object.type="CallExpression"][object.callee.object.name=${RUNNERS}][property.name=${MODIFIERS}]`,
    message: DISABLED_MESSAGE,
  },
  {
    selector:
      'CallExpression[callee.name=/^(?:xit|xtest|xdescribe|fit|fdescribe)$/]',
    message: 'No disabled or focused test may reach main.',
  },
];

/** Preset `react` (spec 2.11), opt-in: a product adds it to its overrides. `web()` includes it. */
export function react(
  files: readonly string[] = ['**/*.tsx', '**/*.jsx'],
): OxlintOverride {
  return { files: [...files], plugins: ['react'], rules: { ...REACT_RULES } };
}

/**
 * `in` finds inherited keys too, so `'constructor' in parsed` is true for
 * every object, and a parsed JSON object can carry an own `__proto__` (spec
 * 2.12). A private brand check (`#field in value`) stays allowed. On in
 * `web()`; any repo can add it to `restrictedSyntax`.
 */
export const NO_IN_OPERATOR: SyntaxRestriction = {
  selector: 'BinaryExpression[operator="in"][left.type!="PrivateIdentifier"]',
  message:
    'No `in` on data: it also finds inherited keys such as constructor and __proto__. Look a key up with Object.hasOwn(value, key), a Set or a Map; narrow a union by a discriminant field or a type guard helper.',
};

/**
 * The rules a `warn` lowering must leave at `error` (spec 2.12): imports
 * across a boundary, banned syntax and the DOM injection sinks. A loosened
 * style rule may warn; these never do.
 */
export const BOUNDARY_RULES: readonly string[] = [
  'no-restricted-imports',
  'loopfactory/layer-imports',
  'loopfactory/restricted-syntax',
  'no-restricted-properties',
  'typescript/consistent-type-assertions',
  'no-implied-eval',
  'unicorn/no-document-cookie',
  'react/no-danger',
  'react/jsx-no-script-url',
];

/** The rules and overrides `web()` adds to the base. */
function webAdditions(options: WebOptions): Additions {
  return {
    name: 'web',
    rules: { ...WEB_RULES, ...WEB_TYPE_RULES, ...COMPLEXITY_RULES },
    overrides: [
      {
        files: [...(options.files ?? WEB_FILES)],
        plugins: ['react', 'jsx-a11y'],
        rules: { ...REACT_RULES, ...REACT_WEB_RULES, ...A11Y_RULES },
      },
      { files: [...TEST_FILES], rules: { 'max-lines-per-function': 'off' } },
      ...castFreeOverrides(options.castFree ?? CAST_FREE, TEST_FILES),
    ],
  };
}

/** The files of a web project that get the React and `jsx-a11y` rules: hooks live in `.ts` files too. */
const WEB_FILES = ['**/*.ts', '**/*.tsx'];

/** The default cast-free zone: the API layer of the web layer map, except its guards. */
const CAST_FREE: CastFreeZone = {
  files: ['src/api/**'],
  except: ['src/api/guards.ts', 'src/api/gen/**'],
};

/** `window` exists only in a browser; `globalThis` everywhere. */
const NO_WINDOW = {
  name: 'window',
  message: 'Use globalThis, so the code runs in Bun and in tests too.',
};

/** Spec 2.12: stray logging and the DOM injection sinks. */
const WEB_RULES: DummyRuleMap = {
  'no-console': 'error',
  'no-restricted-globals': [
    'error',
    NO_WINDOW,
    { name: 'event', message: 'Use the event the handler receives.' },
    { name: 'name', message: 'A bare name is window.name: declare your own.' },
    {
      name: 'status',
      message: 'A bare status is window.status: declare your own.',
    },
  ],
  'no-restricted-properties': [
    'error',
    ...['innerHTML', 'outerHTML', 'insertAdjacentHTML'].map((property) => ({
      property,
      message: `${property} parses markup: build nodes, or set textContent.`,
    })),
    ...['write', 'writeln'].map((property) => ({
      object: 'document',
      property,
      message: `document.${property} parses markup: build nodes instead.`,
    })),
  ],
};

/** Spec 2.12: no implicit truthiness, and the small type-level slips. Type-aware. */
const WEB_TYPE_RULES: DummyRuleMap = {
  'typescript/strict-boolean-expressions': [
    'error',
    { allowString: false, allowNumber: false, allowNullableObject: false },
  ],
  'typescript/no-unnecessary-boolean-literal-compare': 'error',
  'typescript/prefer-nullish-coalescing': 'error',
  'typescript/no-confusing-void-expression': [
    'error',
    { ignoreArrowShorthand: true },
  ],
  'typescript/no-meaningless-void-operator': 'error',
  'typescript/unbound-method': 'error',
  'typescript/promise-function-async': 'error',
};

/** Spec 2.12: a function an agent can review in one read. Tests are exempt from the length cap. */
const COMPLEXITY_RULES: DummyRuleMap = {
  'max-depth': ['error', { max: 3 }],
  'max-params': ['error', { max: 4 }],
  'max-lines-per-function': [
    'error',
    { max: 80, skipBlankLines: true, skipComments: true },
  ],
  complexity: ['error', { max: 12 }],
};

/** Spec 2.11. */
const REACT_RULES: DummyRuleMap = {
  'react/function-component-definition': [
    'error',
    { namedComponents: 'function-declaration' },
  ],
  'react/rules-of-hooks': 'error',
  'react/no-danger': 'error',
  'react/jsx-no-script-url': 'error',
  'react/jsx-no-target-blank': 'error',
  'react/no-unstable-nested-components': 'error',
  'react/self-closing-comp': 'error',
  'react/no-unknown-property': 'error',
  'react/prefer-function-component': 'error',
};

/** Spec 2.12: React rules beside the `react` preset. */
const REACT_WEB_RULES: DummyRuleMap = {
  'react/exhaustive-deps': 'error',
  'react/jsx-key': 'error',
  'react/no-array-index-key': 'error',
  'react/button-has-type': 'error',
  'react/jsx-no-useless-fragment': 'error',
  'react/no-children-prop': 'error',
};

/**
 * Spec 2.12: the recommended set of `jsx-a11y` at the pinned Oxlint, named
 * one by one. The `correctness` category adds the rest of the plugin's
 * correctness rules but one: `prefer-tag-over-role` would replace correct
 * ARIA such as `role="status"` with tags of other behaviour.
 */
const A11Y_RULES: DummyRuleMap = {
  'jsx-a11y/alt-text': 'error',
  'jsx-a11y/anchor-has-content': 'error',
  'jsx-a11y/anchor-is-valid': 'error',
  'jsx-a11y/aria-activedescendant-has-tabindex': 'error',
  'jsx-a11y/aria-props': 'error',
  'jsx-a11y/aria-proptypes': 'error',
  'jsx-a11y/aria-role': 'error',
  'jsx-a11y/aria-unsupported-elements': 'error',
  'jsx-a11y/autocomplete-valid': 'error',
  'jsx-a11y/click-events-have-key-events': 'error',
  'jsx-a11y/heading-has-content': 'error',
  'jsx-a11y/html-has-lang': 'error',
  'jsx-a11y/iframe-has-title': 'error',
  'jsx-a11y/img-redundant-alt': 'error',
  'jsx-a11y/interactive-supports-focus': 'error',
  'jsx-a11y/label-has-associated-control': 'error',
  'jsx-a11y/media-has-caption': 'error',
  'jsx-a11y/mouse-events-have-key-events': 'error',
  'jsx-a11y/no-access-key': 'error',
  'jsx-a11y/no-autofocus': 'error',
  'jsx-a11y/no-distracting-elements': 'error',
  'jsx-a11y/no-interactive-element-to-noninteractive-role': 'error',
  'jsx-a11y/no-noninteractive-element-interactions': 'error',
  'jsx-a11y/no-noninteractive-element-to-interactive-role': 'error',
  'jsx-a11y/no-noninteractive-tabindex': 'error',
  'jsx-a11y/no-redundant-roles': 'error',
  'jsx-a11y/no-static-element-interactions': 'error',
  'jsx-a11y/role-has-required-aria-props': 'error',
  'jsx-a11y/role-supports-aria-props': 'error',
  'jsx-a11y/scope': 'error',
  'jsx-a11y/tabindex-no-positive': 'error',
  'jsx-a11y/prefer-tag-over-role': 'off',
};

/** Spec 2.1. */
const PROMISE_RULES: DummyRuleMap = {
  'typescript/no-floating-promises': ['error', { ignoreVoid: false }],
  'typescript/no-misused-promises': 'error',
  'typescript/require-await': 'error',
  'typescript/return-await': ['error', 'in-try-catch'],
  'typescript/prefer-promise-reject-errors': 'error',
  'prefer-promise-reject-errors': 'error',
  'no-async-promise-executor': 'error',
  'promise/catch-or-return': 'error',
  'promise/no-multiple-resolved': 'error',
  'promise/no-return-in-finally': 'error',
  'promise/no-callback-in-promise': 'error',
  'promise/spec-only': 'error',
};

/** Spec 2.2. */
const TYPE_RULES: DummyRuleMap = {
  'typescript/no-explicit-any': 'error',
  'typescript/no-unsafe-argument': 'error',
  'typescript/no-unsafe-assignment': 'error',
  'typescript/no-unsafe-call': 'error',
  'typescript/no-unsafe-member-access': 'error',
  'typescript/no-unsafe-return': 'error',
  'typescript/no-unsafe-function-type': 'error',
  'typescript/no-deprecated': 'error',
  'typescript/no-unnecessary-condition': 'error',
  'typescript/no-unnecessary-type-assertion': 'error',
  'typescript/no-unnecessary-type-arguments': 'error',
  'typescript/no-unnecessary-type-conversion': 'error',
  'typescript/no-unnecessary-type-constraint': 'error',
  'typescript/no-unnecessary-template-expression': 'error',
  'typescript/no-base-to-string': 'error',
  'typescript/restrict-plus-operands': 'error',
  'typescript/only-throw-error': 'error',
  'typescript/require-array-sort-compare': 'error',
  'typescript/no-misused-spread': 'error',
  'typescript/no-non-null-assertion': 'error',
  'typescript/no-confusing-non-null-assertion': 'error',
  'typescript/no-non-null-asserted-nullish-coalescing': 'error',
  'typescript/non-nullable-type-assertion-style': 'error',
  'typescript/no-empty-object-type': 'error',
  'typescript/ban-ts-comment': 'error',
  'typescript/prefer-ts-expect-error': 'error',
  'typescript/no-useless-default-assignment': 'error',
  'typescript/no-for-in-array': 'error',
};

/** Spec 2.3; `no-restricted-imports` comes from the `restricted` option (spec 2.9). */
const MODULE_RULES: DummyRuleMap = {
  'import/no-default-export': 'error',
  'import/no-mutable-exports': 'error',
  'import/first': 'error',
  'import/newline-after-import': 'error',
  'import/no-duplicates': 'error',
  'import/consistent-type-specifier-style': ['error', 'prefer-top-level'],
  'typescript/consistent-type-imports': 'error',
  'import/export': 'error',
  'import/named': 'error',
  'import/no-absolute-path': 'error',
  'import/no-self-import': 'error',
  'import/no-cycle': 'error',
  'import/no-amd': 'error',
  'import/no-commonjs': 'error',
  'import/no-dynamic-require': 'error',
  'typescript/no-require-imports': 'error',
  'typescript/no-var-requires': 'error',
  'node/no-new-require': 'error',
  'node/no-exports-assign': 'error',
  'unicorn/prefer-node-protocol': 'error',
  'sort-imports': ['error', { ignoreDeclarationSort: true }],
};

/** Spec 2.4. */
const ONE_WAY_RULES: DummyRuleMap = {
  'typescript/consistent-type-definitions': ['error', 'interface'],
  'typescript/array-type': 'error',
  'typescript/consistent-indexed-object-style': 'error',
  'typescript/consistent-type-assertions': 'error',
  'typescript/consistent-generic-constructors': 'error',
  'typescript/no-inferrable-types': 'error',
  'typescript/prefer-function-type': 'error',
  'typescript/adjacent-overload-signatures': 'error',
  'typescript/class-literal-property-style': 'error',
  'typescript/related-getter-setter-pairs': 'error',
  'typescript/explicit-member-accessibility': [
    'error',
    { accessibility: 'no-public' },
  ],
  'typescript/no-namespace': 'error',
  'typescript/no-extraneous-class': 'error',
  'typescript/no-unnecessary-parameter-property-assignment': 'error',
  'typescript/ban-tslint-comment': 'error',
  'typescript/dot-notation': 'error',
};

/** Spec 2.5. */
const CURRENT_FEATURE_RULES: DummyRuleMap = {
  'typescript/prefer-optional-chain': 'error',
  'typescript/prefer-includes': 'error',
  'typescript/prefer-find': 'error',
  'typescript/prefer-for-of': 'error',
  'typescript/prefer-string-starts-ends-with': 'error',
  'typescript/prefer-regexp-exec': 'error',
  'unicorn/prefer-at': 'error',
  'unicorn/prefer-array-find': 'error',
  'unicorn/prefer-blob-reading-methods': 'error',
  'unicorn/prefer-prototype-methods': 'error',
  'prefer-spread': 'error',
  'prefer-rest-params': 'error',
  'object-shorthand': 'error',
  'prefer-arrow-callback': 'error',
  'prefer-const': 'error',
  'no-var': 'error',
  'func-style': ['error', 'declaration', { allowArrowFunctions: true }],
  'no-restricted-globals': ['error', NO_WINDOW],
};

/** Spec 2.6. */
const SUSPICIOUS_RULES: DummyRuleMap = {
  'no-useless-rename': 'error',
  'no-useless-call': 'error',
  'no-useless-concat': 'error',
  'no-useless-constructor': 'error',
  'no-useless-assignment': 'error',
  'no-extra-bind': 'error',
  'no-empty': 'error',
  'no-empty-function': 'error',
  'no-self-compare': 'error',
  'no-unmodified-loop-condition': 'error',
  'no-unreachable-loop': 'error',
  'no-loop-func': 'error',
  'no-inner-declarations': 'error',
  'no-constructor-return': 'error',
  'no-new': 'error',
  'no-new-wrappers': 'error',
  'no-object-constructor': 'error',
  'no-array-constructor': 'error',
  'no-proto': 'error',
  'no-extend-native': 'error',
  'no-implied-eval': 'error',
  'no-throw-literal': 'error',
  'preserve-caught-error': 'error',
  'no-unexpected-multiline': 'error',
  'no-prototype-builtins': 'error',
  'guard-for-in': 'error',
  'no-regex-spaces': 'error',
  'array-callback-return': 'error',
  'block-scoped-var': 'error',
  'accessor-pairs': 'error',
  'symbol-description': 'error',
  radix: 'error',
  eqeqeq: 'error',
  'no-eq-null': 'error',
  'max-nested-callbacks': 'error',
  'max-lines': ['error', { max: 800 }],
  'oxc/approx-constant': 'error',
  'oxc/bad-bitwise-operator': 'error',
  'oxc/misrefactored-assign-op': 'error',
  'oxc/double-comparisons': 'error',
  'oxc/no-this-in-exported-function': 'error',
  'unicorn/no-null': 'error',
  'unicorn/no-empty-file': 'error',
  'unicorn/no-useless-spread': 'error',
  'unicorn/no-useless-fallback-in-spread': 'error',
  'unicorn/no-useless-length-check': 'error',
  'unicorn/no-useless-iterator-to-array': 'error',
  'unicorn/no-useless-error-capture-stack-trace': 'error',
  'unicorn/no-unnecessary-array-flat-depth': 'error',
  'unicorn/no-magic-array-flat-depth': 'error',
  'unicorn/no-array-fill-with-reference-type': 'error',
  'unicorn/no-confusing-array-with': 'error',
  'unicorn/no-instanceof-array': 'error',
  'unicorn/no-negation-in-equality-check': 'error',
  'unicorn/no-accessor-recursion': 'error',
  'unicorn/no-thenable': 'error',
  'unicorn/no-this-assignment': 'error',
  'unicorn/no-static-only-class': 'error',
  'unicorn/no-unreadable-iife': 'error',
  'unicorn/consistent-assert': 'error',
  'unicorn/consistent-empty-array-spread': 'error',
  'unicorn/no-new-buffer': 'error',
  'unicorn/no-document-cookie': 'error',
  'unicorn/require-post-message-target-origin': 'error',
  'unicorn/no-abusive-eslint-disable': 'error',
  'node/handle-callback-err': 'error',
};

/** Spec 2.7: a single leading underscore marks a deliberately unused name. */
const UNUSED_RULES: DummyRuleMap = {
  'no-unused-vars': [
    'error',
    {
      args: 'all',
      caughtErrors: 'all',
      ignoreRestSiblings: true,
      argsIgnorePattern: '^_',
      varsIgnorePattern: '^_',
      caughtErrorsIgnorePattern: '^_',
      destructuredArrayIgnorePattern: '^_',
    },
  ],
};

/** Spec 3: the own rules that need no product options. */
const OWN_RULES: DummyRuleMap = {
  'loopfactory/step-down-types': 'error',
  'loopfactory/step-down-functions': 'error',
  'loopfactory/ban-enum': 'error',
  'loopfactory/ban-switch': 'error',
  'loopfactory/blank-line-after-function': 'error',
  'loopfactory/type-tests-last': 'error',
  'loopfactory/normalized-import-paths': 'error',
  'loopfactory/static-log-message': 'error',
  'loopfactory/identifier-case': 'error',
};

/** Spec 2.10. */
const OFF_ON_PURPOSE: DummyRuleMap = {
  'oxc/no-const-enum': 'off',
  'typescript/no-mixed-enums': 'off',
  'typescript/prefer-enum-initializers': 'off',
  'typescript/prefer-literal-enum-member': 'off',
  'typescript/no-unsafe-enum-comparison': 'off',
  'no-case-declarations': 'off',
  'no-fallthrough': 'off',
  'unicorn/no-useless-switch-case': 'off',
  'no-use-before-define': 'off',
};

interface WebOptions extends LintOptions {
  /** The files that get the React and `jsx-a11y` rules; default every `.ts` and `.tsx` file. */
  readonly files?: readonly string[];
  /** Where a type assertion is banned outright, so a fetch result passes a guard instead of a cast. */
  readonly castFree?: CastFreeZone;
}

interface LintOptions extends BaseOptions {
  /**
   * Paths to skip beside the shared ignore list, such as test fixtures. Each
   * needs a `loosen('ignorePatterns', 'off', { files, reason })` naming it.
   */
  readonly ignore?: readonly string[];
}

interface BaseOptions {
  /** `loopfactory/local-import-style` (spec 3.4): `absolute` for apps, `relative` for libraries. */
  readonly importStyle?:
    | ImportStyle
    | { readonly mode: ImportStyle; readonly exempt?: readonly string[] };
  /** `loopfactory/layer-imports` (spec 3.5), built with `layers()`. */
  readonly layers?: LayerOptions;
  /** `no-restricted-imports` entries for every file (spec 2.9), built with `restrict()` and its patterns. */
  readonly restricted?: readonly Restriction[];
  /** Extra restrictions per file group, built with `zone()`. */
  readonly zones?: readonly Zone[];
  /** `loopfactory/restricted-syntax` entries (spec 3.14). */
  readonly restrictedSyntax?: readonly SyntaxRestriction[];
  /** The name pattern of a type test (spec 3.9), for `step-down-types` and `type-tests-last`. */
  readonly typeTestMarker?: string;
  /** Loosened base rules, built with `loosen()`. */
  readonly loosened?: readonly Loosening[];
}

/** A preset's part of the config, placed by `compose`. */
interface Additions {
  /** The preset the `loosened` check compares with. */
  readonly name?: string;
  readonly rules: DummyRuleMap;
  readonly overrides: readonly OxlintOverride[];
}

type ImportStyle = 'absolute' | 'relative';

interface SyntaxRestriction {
  readonly selector: string;
  readonly message: string;
}
