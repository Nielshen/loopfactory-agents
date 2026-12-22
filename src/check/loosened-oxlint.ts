/**
 * Oxlint config verification for the `loosened` rule
 * (docs/plan/coding-standards.md, section 4.4): checks a loaded
 * `oxlint.config.ts` default export against `base()`. Any weakened core
 * option/category, stripped plugins/jsPlugins, catch-all ignore pattern, other
 * ignore pattern without a `loosen('ignorePatterns', …)` that names it,
 * missing or weakened rule, weakened override without a matching `loosen()`,
 * or `loosen()` without a non-empty reason is a finding.
 */
import { restrictionOverrides } from '../../config/oxlint-helpers.ts';
import type { Restriction, Zone } from '../../config/oxlint-helpers.ts';
import { TEST_FILES, base } from '../../config/oxlint.ts';
import { PLUGIN_PATH } from '../lint-rules/plugin-path.ts';
import { isRecord } from './shared.ts';
import type { Finding } from './shared.ts';

const CONFIG_FILE = 'oxlint.config.ts';
const MAX_MISSING_INDIVIDUAL = 5;
const CATCH_ALL_IGNORE = /^[*/.]+$/u;
const IGNORE_PATTERNS = 'ignorePatterns';
const RESTRICTED_IMPORTS = 'no-restricted-imports';
const RULE_ALIASES: readonly (readonly [string, string])[] = [
  ['@typescript-eslint/', 'typescript/'],
  ['eslint/', ''],
  ['import-x/', 'import/'],
  ['jsx-a11y-x/', 'jsx-a11y/'],
  ['n/', 'node/'],
];

/**
 * Checks a loaded `oxlint.config.ts` default export against `base()`.
 * Returns no findings when `config` is `undefined` (no `oxlint.config.ts`).
 */
export function lintConfigFindings(config: unknown): Finding[] {
  if (config === undefined) return [];
  if (!isRecord(config))
    return [
      {
        file: CONFIG_FILE,
        message: 'oxlint.config.ts has no default export object',
      },
    ];
  const reference = baseReference();
  const flat = flattenLintConfig(config);
  const { declared, findings } = validateDeclared(flat.rawDeclared);
  const globalLoosened = new Set(
    declared
      .filter((entry) => entry.files === undefined)
      .map((entry) => entry.rule),
  );
  const generatedRestrictions = generatedRestrictionOverrides(flat);
  findings.push(
    ...coreOptionFindings(flat),
    ...pluginFindings(flat, reference),
    ...ignoreFindings(flat, reference, declared),
    ...rootRuleFindings(flat, reference, globalLoosened),
    ...overrideRuleFindings(
      flat,
      reference,
      globalLoosened,
      declared,
      generatedRestrictions,
    ),
  );
  return findings;
}

function validateDeclared(raw: readonly unknown[]): {
  declared: DeclaredLoosening[];
  findings: Finding[];
} {
  const declared: DeclaredLoosening[] = [];
  const findings: Finding[] = [];
  for (const item of raw) {
    if (!isRecord(item)) {
      findings.push({
        file: CONFIG_FILE,
        message: 'malformed loosen() entry in settings.loopfactory.loosened',
      });
      continue;
    }
    const rawRule = typeof item.rule === 'string' ? item.rule.trim() : '';
    const reason = typeof item.reason === 'string' ? item.reason.trim() : '';
    if (rawRule === '') {
      findings.push({
        file: CONFIG_FILE,
        message: 'loosen() entry needs a non-empty rule name',
      });
      continue;
    }
    const rule = normalizeRuleName(rawRule);
    if (reason === '')
      findings.push({
        file: CONFIG_FILE,
        message: `loosen() for ${rule} needs a non-empty reason`,
      });
    const files = Array.isArray(item.files)
      ? item.files.map(String)
      : undefined;
    declared.push({
      rule,
      reason,
      ...(files === undefined ? {} : { files }),
    });
  }
  return { declared, findings };
}

function coreOptionFindings(flat: FlatLintConfig): Finding[] {
  const findings: Finding[] = [];
  if (flat.options.typeAware !== true)
    findings.push({
      file: CONFIG_FILE,
      message: 'options.typeAware is off or missing; extend lintConfig()',
    });
  if (flat.options.denyWarnings !== true)
    findings.push({
      file: CONFIG_FILE,
      message: 'options.denyWarnings is off or missing; extend lintConfig()',
    });
  if (flat.options.reportUnusedDisableDirectives !== 'error')
    findings.push({
      file: CONFIG_FILE,
      message:
        'options.reportUnusedDisableDirectives is weakened or missing; extend lintConfig()',
    });
  if (flat.categories.correctness !== 'error')
    findings.push({
      file: CONFIG_FILE,
      message:
        'categories.correctness is weakened or missing; extend lintConfig()',
    });
  return findings;
}

function pluginFindings(
  flat: FlatLintConfig,
  reference: BaseReference,
): Finding[] {
  const findings: Finding[] = [];
  const rootPlugins = new Set(flat.plugins ?? []);
  const missingPlugins = reference.plugins.filter(
    (plugin) => !rootPlugins.has(plugin),
  );
  if (missingPlugins.length > 0)
    findings.push({
      file: CONFIG_FILE,
      message: `base plugins missing: ${missingPlugins.join(', ')}`,
    });
  if (!(flat.jsPlugins ?? []).includes(PLUGIN_PATH))
    findings.push({
      file: CONFIG_FILE,
      message: 'base jsPlugins missing loopfactory plugin',
    });
  return findings;
}

/** A path outside the shared ignore list skips every rule, so it needs a `loosen()` too. */
function ignoreFindings(
  flat: FlatLintConfig,
  reference: BaseReference,
  declared: readonly DeclaredLoosening[],
): Finding[] {
  const allowed = new Set([
    ...reference.ignorePatterns,
    ...declared
      .filter((entry) => entry.rule === IGNORE_PATTERNS)
      .flatMap((entry) => entry.files ?? []),
  ]);
  return flat.ignorePatterns.flatMap((pattern) => {
    const catchAll = CATCH_ALL_IGNORE.test(pattern.trim());
    if (!catchAll && allowed.has(pattern)) return [];
    return [
      {
        file: CONFIG_FILE,
        message: catchAll
          ? `ignorePatterns contains catch-all pattern "${pattern}"`
          : `ignorePatterns has "${pattern}" without loosen('ignorePatterns', 'off', { files, reason })`,
      },
    ];
  });
}

function rootRuleFindings(
  flat: FlatLintConfig,
  reference: BaseReference,
  globalLoosened: ReadonlySet<string>,
): Finding[] {
  const missing: string[] = [];
  const findings: Finding[] = [];
  for (const [rule, expected] of reference.activeRules) {
    if (globalLoosened.has(rule)) continue;
    const actual = flat.rules[rule];
    if (actual === undefined) {
      missing.push(rule);
      continue;
    }
    if (!isWeakenedRule(rule, actual, expected)) continue;
    const level = ruleSeverity(actual);
    findings.push({
      file: CONFIG_FILE,
      message:
        level !== 'error'
          ? `base rule ${rule} is set to ${level} without loosen()`
          : `base rule ${rule} options are weakened without loosen()`,
    });
  }
  for (const [rule, actual] of Object.entries(flat.rules)) {
    if (
      reference.activeRules.has(rule) ||
      reference.offOnPurpose.has(rule) ||
      globalLoosened.has(rule)
    )
      continue;
    const level = ruleSeverity(actual);
    if (level !== 'error')
      findings.push({
        file: CONFIG_FILE,
        message: `rule ${rule} is set to ${level} without loosen()`,
      });
  }
  if (missing.length > MAX_MISSING_INDIVIDUAL)
    findings.unshift({
      file: CONFIG_FILE,
      message: `base config is not extended (${missing.length} base rules missing, including ${missing.slice(0, 3).join(', ')})`,
    });
  else
    for (const rule of missing)
      findings.push({
        file: CONFIG_FILE,
        message: `base rule ${rule} is missing; extend lintConfig() or loosen it with loosen()`,
      });
  return findings;
}

function overrideRuleFindings(
  flat: FlatLintConfig,
  reference: BaseReference,
  globalLoosened: ReadonlySet<string>,
  declared: readonly DeclaredLoosening[],
  generatedRestrictions: readonly LintOverride[],
): Finding[] {
  const findings: Finding[] = [];
  const basePluginSet = new Set(reference.plugins);
  for (const override of flat.overrides) {
    const files =
      override.files.length === 0 ? '(no files)' : override.files.join(', ');
    if (override.plugins !== undefined) {
      if (override.plugins.length === 0)
        findings.push({
          file: CONFIG_FILE,
          message: `override for ${files} clears plugins`,
        });
      else {
        const namesBase = override.plugins.some((plugin) =>
          basePluginSet.has(plugin),
        );
        const dropped = reference.plugins.filter(
          (plugin) => !override.plugins?.includes(plugin),
        );
        if (namesBase && dropped.length > 0)
          findings.push({
            file: CONFIG_FILE,
            message: `override for ${files} omits base plugins: ${dropped.join(', ')}`,
          });
      }
    }
    if (
      override.jsPlugins !== undefined &&
      !override.jsPlugins.includes(PLUGIN_PATH)
    )
      findings.push({
        file: CONFIG_FILE,
        message: `override for ${files} strips base jsPlugins`,
      });
    for (const [rule, actual] of Object.entries(override.rules)) {
      if (isBuiltInExemption(override, rule, actual, reference)) continue;
      if (
        rule === RESTRICTED_IMPORTS &&
        matchesGeneratedRestriction(
          override.files,
          actual,
          generatedRestrictions,
        )
      )
        continue;
      if (ruleSeverity(actual) !== 'error') {
        if (!isCoveredByLoosen(rule, override.files, globalLoosened, declared))
          findings.push({
            file: CONFIG_FILE,
            message: `override for ${files} loosens ${rule} without loosen()`,
          });
        continue;
      }
      const expected =
        reference.activeRules.get(rule) ??
        reference.overrideRules.get(rule) ??
        (ruleSeverity(flat.rules[rule]) === 'error'
          ? flat.rules[rule]
          : undefined);
      if (expected === undefined || !isWeakenedRule(rule, actual, expected))
        continue;
      if (isCoveredByLoosen(rule, override.files, globalLoosened, declared))
        continue;
      findings.push({
        file: CONFIG_FILE,
        message: `override for ${files} loosens ${rule} without loosen()`,
      });
    }
  }
  return findings;
}

function isBuiltInExemption(
  override: LintOverride,
  rule: string,
  actual: unknown,
  reference: BaseReference,
): boolean {
  if (
    rule === 'jsx-a11y/prefer-tag-over-role' &&
    ruleSeverity(actual) === 'off' &&
    override.plugins?.includes('jsx-a11y') === true
  )
    return true;
  return reference.exemptions.some(
    (exemption) =>
      exemption.rule === rule &&
      sameJson(override.files, exemption.files) &&
      sameJson(actual, exemption.setting),
  );
}

function generatedRestrictionOverrides(flat: FlatLintConfig): LintOverride[] {
  if (flat.restricted.length === 0 && flat.zones.length === 0) return [];
  return restrictionOverrides(flat.restricted, flat.zones, TEST_FILES).map(
    (override) => ({
      files: override.files.map(String),
      rules: isRecord(override.rules) ? normalizeRuleMap(override.rules) : {},
    }),
  );
}

function matchesGeneratedRestriction(
  files: readonly string[],
  actual: unknown,
  generated: readonly LintOverride[],
): boolean {
  return generated.some(
    (entry) =>
      sameJson(files, entry.files) &&
      sameJson(actual, entry.rules[RESTRICTED_IMPORTS]),
  );
}

function isCoveredByLoosen(
  rule: string,
  files: readonly string[],
  globalLoosened: ReadonlySet<string>,
  declared: readonly DeclaredLoosening[],
): boolean {
  if (globalLoosened.has(rule)) return true;
  if (files.length === 0) return false;
  return declared.some(
    (entry) =>
      entry.rule === rule &&
      entry.files !== undefined &&
      files.every((glob) => entry.files?.includes(glob) === true),
  );
}

function isWeakenedRule(
  rule: string,
  actual: unknown,
  expected: unknown,
): boolean {
  if (ruleSeverity(actual) !== 'error') return true;
  const actualOptions = ruleOptions(actual);
  const expectedOptions = ruleOptions(expected);
  if (sameJson(actualOptions, expectedOptions)) return false;
  if (rule === 'max-lines')
    return isWeakerMaxLines(actualOptions, expectedOptions);
  if (rule === 'no-restricted-globals')
    return !containsAllJson(actualOptions, expectedOptions);
  if (rule === RESTRICTED_IMPORTS)
    return !preservesRestrictedImports(actualOptions[0], expectedOptions[0]);
  if (rule === 'loopfactory/restricted-syntax')
    return !containsAllArrayEntries(actualOptions[0], expectedOptions[0]);
  if (rule === 'typescript/consistent-type-assertions')
    return !isNeverAssertions(actualOptions);
  return true;
}

function preservesRestrictedImports(
  actual: unknown,
  expected: unknown,
): boolean {
  if (!isRecord(actual) || !isRecord(expected)) return false;
  const actualPaths: readonly unknown[] = Array.isArray(actual.paths)
    ? actual.paths
    : [];
  const expectedPaths: readonly unknown[] = Array.isArray(expected.paths)
    ? expected.paths
    : [];
  const actualPatterns: readonly unknown[] = Array.isArray(actual.patterns)
    ? actual.patterns
    : [];
  const expectedPatterns: readonly unknown[] = Array.isArray(expected.patterns)
    ? expected.patterns
    : [];
  return (
    containsAllJson(actualPaths, expectedPaths) &&
    containsAllJson(actualPatterns, expectedPatterns)
  );
}

function isWeakerMaxLines(
  actual: readonly unknown[],
  expected: readonly unknown[],
): boolean {
  const actualConfig = actual[0];
  const expectedConfig = expected[0];
  if (!isRecord(actualConfig) || !isRecord(expectedConfig)) return true;
  if (
    typeof actualConfig.max !== 'number' ||
    typeof expectedConfig.max !== 'number'
  )
    return true;
  if (actualConfig.max > expectedConfig.max) return true;
  if (
    actualConfig.skipBlankLines === true ||
    actualConfig.skipComments === true
  )
    return true;
  return false;
}

function isNeverAssertions(actual: readonly unknown[]): boolean {
  return (
    actual.length === 1 &&
    isRecord(actual[0]) &&
    actual[0].assertionStyle === 'never'
  );
}

function containsAllArrayEntries(actual: unknown, expected: unknown): boolean {
  return (
    Array.isArray(actual) &&
    Array.isArray(expected) &&
    containsAllJson(actual, expected)
  );
}

function containsAllJson(
  actual: readonly unknown[],
  expected: readonly unknown[],
): boolean {
  const present = new Set(actual.map((item) => JSON.stringify(item)));
  return expected.every((item) => present.has(JSON.stringify(item)));
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function ruleOptions(setting: unknown): unknown[] {
  return Array.isArray(setting) ? setting.slice(1) : [];
}

let cachedReference: BaseReference | undefined;

function baseReference(): BaseReference {
  if (cachedReference !== undefined) return cachedReference;
  const flat = flattenLintConfig(base());
  const activeRules = new Map<string, unknown>();
  const offOnPurpose = new Set<string>();
  for (const [rule, setting] of Object.entries(flat.rules))
    if (ruleSeverity(setting) === 'error') activeRules.set(rule, setting);
    else if (ruleSeverity(setting) === 'off') offOnPurpose.add(rule);
  const overrideRules = new Map<string, unknown>();
  const exemptions: BuiltInExemption[] = [
    // `web()` exempts test files from its own `max-lines-per-function` cap.
    { files: [...TEST_FILES], rule: 'max-lines-per-function', setting: 'off' },
  ];
  for (const override of flat.overrides) {
    for (const [rule, setting] of Object.entries(override.rules)) {
      if (ruleSeverity(setting) === 'error') overrideRules.set(rule, setting);
      else if (ruleSeverity(setting) === 'off')
        exemptions.push({ files: override.files, rule, setting });
    }
  }
  cachedReference = {
    plugins: flat.plugins ?? [],
    ignorePatterns: flat.ignorePatterns,
    activeRules,
    offOnPurpose,
    overrideRules,
    exemptions,
  };
  return cachedReference;
}

function ruleSeverity(setting: unknown): 'off' | 'warn' | 'error' | 'unknown' {
  const raw: unknown = Array.isArray(setting) ? setting[0] : setting;
  if (raw === 'off' || raw === 'allow' || raw === 0) return 'off';
  if (raw === 'warn' || raw === 1) return 'warn';
  if (raw === 'error' || raw === 'deny' || raw === 2) return 'error';
  return 'unknown';
}

function flattenLintConfig(config: unknown): FlatLintConfig {
  const flat: {
    plugins: string[] | undefined;
    jsPlugins: string[] | undefined;
    ignorePatterns: string[];
    options: Record<string, unknown>;
    categories: Record<string, unknown>;
    rules: Record<string, unknown>;
    overrides: LintOverride[];
    rawDeclared: unknown[];
    restricted: Restriction[];
    zones: Zone[];
  } = {
    plugins: undefined,
    jsPlugins: undefined,
    ignorePatterns: [],
    options: {},
    categories: {},
    rules: {},
    overrides: [],
    rawDeclared: [],
    restricted: [],
    zones: [],
  };
  if (!isRecord(config)) return flat;
  const parents: unknown[] = Array.isArray(config.extends)
    ? config.extends
    : [];
  for (const parent of parents) {
    const inherited = flattenLintConfig(parent);
    if (inherited.plugins !== undefined) flat.plugins = [...inherited.plugins];
    if (inherited.jsPlugins !== undefined)
      flat.jsPlugins = [...inherited.jsPlugins];
    flat.ignorePatterns.push(...inherited.ignorePatterns);
    Object.assign(flat.options, inherited.options);
    Object.assign(flat.categories, inherited.categories);
    Object.assign(flat.rules, inherited.rules);
    flat.overrides.push(...inherited.overrides);
    flat.rawDeclared.push(...inherited.rawDeclared);
    flat.restricted.push(...inherited.restricted);
    flat.zones.push(...inherited.zones);
  }
  if (Array.isArray(config.plugins)) flat.plugins = config.plugins.map(String);
  if (Array.isArray(config.jsPlugins))
    flat.jsPlugins = config.jsPlugins.map(String);
  if (Array.isArray(config.ignorePatterns))
    flat.ignorePatterns.push(...config.ignorePatterns.map(String));
  if (isRecord(config.options)) Object.assign(flat.options, config.options);
  if (isRecord(config.categories))
    Object.assign(flat.categories, config.categories);
  if (isRecord(config.rules))
    Object.assign(flat.rules, normalizeRuleMap(config.rules));
  for (const override of Array.isArray(config.overrides)
    ? config.overrides
    : []) {
    if (!isRecord(override)) continue;
    const plugins = Array.isArray(override.plugins)
      ? override.plugins.map(String)
      : undefined;
    const jsPlugins = Array.isArray(override.jsPlugins)
      ? override.jsPlugins.map(String)
      : undefined;
    flat.overrides.push({
      files: Array.isArray(override.files) ? override.files.map(String) : [],
      rules: isRecord(override.rules) ? normalizeRuleMap(override.rules) : {},
      ...(plugins === undefined ? {} : { plugins }),
      ...(jsPlugins === undefined ? {} : { jsPlugins }),
    });
  }
  const settings = isRecord(config.settings)
    ? config.settings.loopfactory
    : undefined;
  if (isRecord(settings)) {
    if (Array.isArray(settings.loosened)) {
      const declared: readonly unknown[] = settings.loosened;
      flat.rawDeclared.push(...declared);
    }
    if (Array.isArray(settings.restricted))
      flat.restricted.push(...parseRestrictions(settings.restricted));
    if (Array.isArray(settings.zones))
      flat.zones.push(...parseZones(settings.zones));
  }
  return flat;
}

function normalizeRuleMap(
  rules: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [rule, setting] of Object.entries(rules))
    normalized[normalizeRuleName(rule)] = setting;
  return normalized;
}

function normalizeRuleName(rule: string): string {
  for (const [prefix, target] of RULE_ALIASES)
    if (rule.startsWith(prefix)) return `${target}${rule.slice(prefix.length)}`;
  return rule;
}

function parseZones(raw: readonly unknown[]): Zone[] {
  const zones: Zone[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !Array.isArray(item.files)) continue;
    zones.push({
      files: item.files.map(String),
      restricted: Array.isArray(item.restricted)
        ? parseRestrictions(item.restricted)
        : [],
    });
  }
  return zones;
}

function parseRestrictions(raw: readonly unknown[]): Restriction[] {
  const list: Restriction[] = [];
  for (const item of raw) {
    if (!isRecord(item) || !isRecord(item.entry)) continue;
    const entry = parseRestrictionEntry(item.entry);
    if (entry === undefined) continue;
    const exceptIn = Array.isArray(item.exceptIn)
      ? item.exceptIn.map(String)
      : undefined;
    list.push({
      entry,
      ...(item.productOnly === true ? { productOnly: true } : {}),
      ...(exceptIn === undefined ? {} : { exceptIn }),
    });
  }
  return list;
}

function parseRestrictionEntry(
  raw: Readonly<Record<string, unknown>>,
): Restriction['entry'] | undefined {
  if (typeof raw.message !== 'string') return undefined;
  const importNames = Array.isArray(raw.importNames)
    ? raw.importNames.map(String)
    : undefined;
  const allowTypeImports =
    typeof raw.allowTypeImports === 'boolean'
      ? raw.allowTypeImports
      : undefined;
  const common = {
    message: raw.message,
    ...(importNames === undefined ? {} : { importNames }),
    ...(allowTypeImports === undefined ? {} : { allowTypeImports }),
  };
  if (typeof raw.name === 'string') return { name: raw.name, ...common };
  if (Array.isArray(raw.group))
    return { group: raw.group.map(String), ...common };
  return undefined;
}

interface FlatLintConfig {
  readonly plugins: readonly string[] | undefined;
  readonly jsPlugins: readonly string[] | undefined;
  readonly ignorePatterns: readonly string[];
  readonly options: Readonly<Record<string, unknown>>;
  readonly categories: Readonly<Record<string, unknown>>;
  readonly rules: Readonly<Record<string, unknown>>;
  readonly overrides: readonly LintOverride[];
  readonly rawDeclared: readonly unknown[];
  readonly restricted: readonly Restriction[];
  readonly zones: readonly Zone[];
}

interface LintOverride {
  readonly files: readonly string[];
  readonly rules: Readonly<Record<string, unknown>>;
  readonly plugins?: readonly string[];
  readonly jsPlugins?: readonly string[];
}

interface DeclaredLoosening {
  readonly rule: string;
  readonly reason: string;
  readonly files?: readonly string[];
}

interface BaseReference {
  readonly plugins: readonly string[];
  readonly ignorePatterns: readonly string[];
  readonly activeRules: ReadonlyMap<string, unknown>;
  readonly offOnPurpose: ReadonlySet<string>;
  readonly overrideRules: ReadonlyMap<string, unknown>;
  readonly exemptions: readonly BuiltInExemption[];
}

interface BuiltInExemption {
  readonly files: readonly string[];
  readonly rule: string;
  readonly setting: unknown;
}
