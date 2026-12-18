/**
 * The helpers of `@nielshen/loopfactory/oxlint` (docs/plan/coding-standards.md, sections 4.2 and 4.4): `layers`,
 * `zone`, `restrict` with the restriction patterns of spec 2.9, and `loosen`.
 * They return plain descriptions; `base()` turns them into rules and
 * overrides. Oxlint overrides replace a rule's options instead of merging
 * them, so every override of `no-restricted-imports` that `base()` writes
 * carries the base entries again (spec 2.9, 3.15).
 */
import type { DummyRule, DummyRuleMap, OxlintOverride } from 'oxlint';

/** The layer map of `loopfactory/layer-imports`: each layer and the layers it must not import. */
export function layers(
  banned: Readonly<Record<string, readonly string[]>>,
  packages: Readonly<Record<string, string>> = {},
): LayerOptions {
  return { layers: banned, packages };
}

/** Extra import restrictions for one group of files, on top of the base entries. */
export function zone(
  files: readonly string[],
  restricted: readonly Restriction[],
): Zone {
  return { files, restricted };
}

/** Product code may not import from test-helper or mock directories. */
export function noTestHelpers(
  group: readonly string[] = [
    '**/test-helpers/**',
    '**/__mocks__/**',
    '**/mocks/**',
  ],
): Restriction {
  return restrict(
    {
      group,
      message: 'Product code may not import test helpers or mocks.',
    },
    { productOnly: true },
  );
}

/** A large library with a barrel entry: deep imports only; type imports from the barrel stay allowed. */
export function deepImportsOnly(library: string): Restriction {
  return restrict({
    name: library,
    allowTypeImports: true,
    message: `Import from a deep path of ${library}, not from its barrel.`,
  });
}

/** A deep-clone helper: use the built-in `structuredClone`. */
export function useStructuredClone(
  modules: readonly string[] = ['lodash/cloneDeep', 'lodash.clonedeep'],
): Restriction[] {
  return modules.map((name) =>
    restrict({ name, message: 'Use the built-in structuredClone.' }),
  );
}

/** A library component that the project wraps: import the wrapper. */
export function useWrapper(
  library: string,
  importNames: readonly string[],
  wrapper: string,
): Restriction {
  return restrict({
    name: library,
    importNames,
    message: `Import ${importNames.join(', ')} from ${wrapper}, which wraps ${library}.`,
  });
}

/** An infrastructure client (database, cache, queue): only its owner's files may import it. */
export function ownedBy(
  client: string,
  ownerFiles: readonly string[],
): Restriction {
  return restrict(
    {
      name: client,
      message: `Only ${ownerFiles.join(', ')} may import ${client}; go through its owner.`,
    },
    { exceptIn: ownerFiles },
  );
}

/** A library's default export where a named one exists: import the named one. */
export function useNamedImport(library: string, named: string): Restriction {
  return restrict({
    name: library,
    importNames: ['default'],
    message: `Import { ${named} } from ${library} instead of its default export.`,
  });
}

/** One import restriction: a module by name, or a group of path patterns. */
export function restrict(
  entry: RestrictedPath | RestrictedPattern,
  scope: RestrictionScope = {},
): Restriction {
  return { entry, ...scope };
}

/**
 * The one way to loosen a base rule (docs/plan/coding-standards.md, section 4.4): off, weaker options
 * or fewer files, always with a reason. `check` prints every loosening.
 */
export function loosen(
  rule: string,
  setting: DummyRule,
  scope: { readonly files?: readonly string[]; readonly reason: string },
): Loosening {
  return { rule, setting, ...scope };
}

/**
 * The overrides for test files, zones and owners, in an order that composes
 * them: Oxlint applies overrides in turn and each replaces the rule's options,
 * so every override repeats what still applies to its files. Test files get
 * the entries without the product-only ones; each zone repeats the base
 * entries and has a test-file variant; owners come last and keep the extras
 * of every zone that contains them.
 */
export function restrictionOverrides(
  restricted: readonly Restriction[],
  zones: readonly Zone[],
  testFiles: readonly string[],
): OxlintOverride[] {
  const overrides: OxlintOverride[] = [];
  const add = (
    files: readonly string[],
    list: readonly Restriction[],
  ): void => {
    if (files.length === 0) return;
    overrides.push({
      files: [...files],
      rules: { 'no-restricted-imports': restrictedImportsRule(list) },
    });
  };
  const inTests = (list: readonly Restriction[]): Restriction[] =>
    list.filter((restriction) => restriction.productOnly !== true);
  if (restricted.length > 0) add(testFiles, inTests(restricted));
  for (const zone of zones) {
    const list = [...restricted, ...zone.restricted];
    add(zone.files, list);
    add(testVariants(zone.files, testFiles), inTests(list));
  }
  for (const owned of restricted) {
    const ownerFiles = owned.exceptIn;
    if (ownerFiles === undefined) continue;
    const extra = zones
      .filter((zone) =>
        ownerFiles.every((glob) =>
          zone.files.some((outer) => globWithin(glob, outer)),
        ),
      )
      .flatMap((zone) => zone.restricted);
    const list = [...restricted.filter((other) => other !== owned), ...extra];
    add(ownerFiles, list);
    add(testVariants(ownerFiles, testFiles), inTests(list));
  }
  return overrides;
}

/**
 * The overrides of a cast-free zone (spec 2.12): `typescript/consistent-type-assertions`
 * with `assertionStyle: 'never'` in its files, back to the base setting in
 * its exceptions and in test files.
 */
export function castFreeOverrides(
  zone: CastFreeZone,
  testFiles: readonly string[],
): OxlintOverride[] {
  const exempt = [
    ...(zone.except ?? []),
    ...testVariants(zone.files, testFiles),
  ];
  const never: DummyRuleMap = {
    'typescript/consistent-type-assertions': [
      'error',
      { assertionStyle: 'never' },
    ],
  };
  const asBase: DummyRuleMap = {
    'typescript/consistent-type-assertions': 'error',
  };
  return [
    { files: [...zone.files], rules: never },
    ...(exempt.length > 0 ? [{ files: exempt, rules: asBase }] : []),
  ];
}

/** The test files under directory globs: `src/ui/**` and `**\/*.test.ts` give `src/ui/**\/*.test.ts`. */
export function testVariants(
  globs: readonly string[],
  testFiles: readonly string[],
): string[] {
  return globs.flatMap((glob) =>
    glob.endsWith('/**')
      ? testFiles.map((test) => `${glob}/${test.replace(/^\*\*\//, '')}`)
      : [],
  );
}

/** Whether every file `inner` matches lies under the directory glob `outer` (`dir/**`). */
export function globWithin(inner: string, outer: string): boolean {
  return (
    outer.endsWith('/**') &&
    (inner === outer || inner.startsWith(outer.slice(0, -2)))
  );
}

/** The `no-restricted-imports` setting for `restricted`. */
export function restrictedImportsRule(
  restricted: readonly Restriction[],
): RestrictedImportsRule {
  const paths: OxlintPath[] = [];
  const patterns: OxlintPattern[] = [];
  for (const { entry } of restricted) {
    const names =
      entry.importNames === undefined
        ? {}
        : { importNames: [...entry.importNames] };
    const types =
      entry.allowTypeImports === undefined
        ? {}
        : { allowTypeImports: entry.allowTypeImports };
    if ('name' in entry)
      paths.push({
        name: entry.name,
        ...names,
        ...types,
        message: entry.message,
      });
    else
      patterns.push({
        group: [...entry.group],
        ...names,
        ...types,
        message: entry.message,
      });
  }
  return ['error', { paths, patterns }];
}

/** The overrides that carry the loosenings with files; those without files change the base rules. */
export function looseningOverrides(
  loosened: readonly Loosening[],
): OxlintOverride[] {
  return loosened.flatMap((loosening) =>
    loosening.files === undefined
      ? []
      : [
          {
            files: [...loosening.files],
            rules: { [loosening.rule]: loosening.setting },
          },
        ],
  );
}

export interface LayerOptions {
  readonly layers: Readonly<Record<string, readonly string[]>>;
  readonly packages: Readonly<Record<string, string>>;
}

export interface Zone {
  readonly files: readonly string[];
  readonly restricted: readonly Restriction[];
}

/** Files where no type assertion may appear, and the files inside them that may still assert. */
export interface CastFreeZone {
  readonly files: readonly string[];
  readonly except?: readonly string[];
}

export interface Restriction extends RestrictionScope {
  readonly entry: RestrictedPath | RestrictedPattern;
}

interface RestrictionScope {
  /** Product code only: test files may import it. */
  readonly productOnly?: boolean;
  /** Files that may import it, such as the owner of a client. */
  readonly exceptIn?: readonly string[];
}

interface RestrictedPath {
  readonly name: string;
  readonly importNames?: readonly string[];
  readonly allowTypeImports?: boolean;
  readonly message: string;
}

interface RestrictedPattern {
  readonly group: readonly string[];
  readonly importNames?: readonly string[];
  readonly allowTypeImports?: boolean;
  readonly message: string;
}

export interface Loosening {
  readonly rule: string;
  readonly setting: DummyRule;
  readonly files?: readonly string[];
  readonly reason: string;
}

type OxlintPath = Extract<
  NonNullable<
    Extract<RestrictedImportsOptions, { paths?: unknown }>['paths']
  >[number],
  { name: string }
>;
type OxlintPattern = Extract<
  NonNullable<
    Extract<RestrictedImportsOptions, { patterns?: unknown }>['patterns']
  >[number],
  object
>;

type RestrictedImportsOptions = Extract<
  RestrictedImportsRule,
  readonly unknown[]
>[1];

type RestrictedImportsRule = NonNullable<DummyRuleMap['no-restricted-imports']>;
