/**
 * Oxlint config verification for the `loosened` rule
 * (docs/plan/coding-standards.md, section 4.4): checks a loaded
 * `oxlint.config.ts` default export against `base()`, or `web()` when that
 * preset built it. Any weakened core
 * option/category, stripped plugins/jsPlugins, catch-all ignore pattern, other
 * ignore pattern without a `loosen('ignorePatterns', …)` that names it,
 * missing or weakened rule, weakened override without a matching `loosen()`,
 * a rule named twice, or `loosen()` without a non-empty reason is a finding.
 * A `loosen()` covers a setting as weak as the declared one, no weaker.
 */
import { restrictionOverrides } from '../../config/oxlint-helpers.ts';
import { TEST_FILES, base, web } from '../../config/oxlint.ts';
import { PLUGIN_PATH } from '../lint-rules/plugin-path.ts';
import {
  flattenLintConfig,
  normalizeRuleMap,
  normalizeRuleName,
  ruleSeverity,
} from './lint-config-flat.ts';
import type { FlatLintConfig, LintOverride } from './lint-config-flat.ts';
import { isRecord } from './shared.ts';
import type { Finding } from './shared.ts';

const CONFIG_FILE = 'oxlint.config.ts';
const MAX_MISSING_INDIVIDUAL = 5;
const CATCH_ALL_IGNORE = /^[*/.]+$/u;
const IGNORE_PATTERNS = 'ignorePatterns';
const TYPE_TEST_RULES: ReadonlySet<string> = new Set([
  'loopfactory/step-down-types',
  'loopfactory/type-tests-last',
]);
const RESTRICTED_IMPORTS = 'no-restricted-imports';
/**
 * Checks a loaded `oxlint.config.ts` default export against `base()`.
 * Returns no findings when `config` is `undefined` (no `oxlint.config.ts`).
 * `categoryRules` are on without being named, so naming one with options may
 * only loosen it.
 */
export function lintConfigFindings(
  config: unknown,
  categoryRules: ReadonlySet<string> = new Set(),
): Finding[] {
  if (config === undefined) return [];
  if (!isRecord(config))
    return [
      {
        file: CONFIG_FILE,
        message: 'oxlint.config.ts has no default export object',
      },
    ];
  const flat = flattenLintConfig(config);
  const reference = presetReference(flat.web);
  const { declared, findings } = validateDeclared(flat.rawDeclared);
  const generatedRestrictions = generatedRestrictionOverrides(flat);
  findings.push(
    ...coreOptionFindings(flat),
    ...pluginFindings(flat, reference),
    ...ignoreFindings(flat, reference, declared),
    ...duplicateFindings(flat),
    ...rootRuleFindings(flat, reference, declared, categoryRules),
    ...overrideRuleFindings(
      flat,
      reference,
      declared,
      generatedRestrictions,
      categoryRules,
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
      setting: item.setting,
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

/** Two spellings of one rule in one map: which one wins shows only in oxlint. */
function duplicateFindings(flat: FlatLintConfig): Finding[] {
  return [...new Set(flat.duplicates)].map((rule) => ({
    file: CONFIG_FILE,
    message: `rule ${rule} is set twice under two names; keep one`,
  }));
}

function rootRuleFindings(
  flat: FlatLintConfig,
  reference: BaseReference,
  declared: readonly DeclaredLoosening[],
  categoryRules: ReadonlySet<string>,
): Finding[] {
  const missing: string[] = [];
  const findings: Finding[] = [];
  for (const [rule, expected] of reference.activeRules) {
    const actual = flat.rules[rule];
    if (actual === undefined) {
      missing.push(rule);
      continue;
    }
    if (
      !isWeakenedRule(rule, actual, expected) ||
      isCoveredByLoosen(rule, actual, undefined, declared)
    )
      continue;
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
      isCoveredByLoosen(rule, actual, undefined, declared)
    )
      continue;
    const level = ruleSeverity(actual);
    if (level !== 'error')
      findings.push({
        file: CONFIG_FILE,
        message: `rule ${rule} is set to ${level} without loosen()`,
      });
    else if (categoryRules.has(rule) && isWeakenedRule(rule, actual, 'error'))
      findings.push({
        file: CONFIG_FILE,
        message: `rule ${rule} has options without loosen()`,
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
  declared: readonly DeclaredLoosening[],
  generatedRestrictions: readonly LintOverride[],
  categoryRules: ReadonlySet<string>,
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
        if (!isCoveredByLoosen(rule, actual, override.files, declared))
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
          : undefined) ??
        (categoryRules.has(rule) ? 'error' : undefined);
      if (expected === undefined || !isWeakenedRule(rule, actual, expected))
        continue;
      if (isCoveredByLoosen(rule, actual, override.files, declared)) continue;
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

/** Whether a `loosen()` for these files (`undefined`: the root rules) declares a setting this weak. */
function isCoveredByLoosen(
  rule: string,
  actual: unknown,
  files: readonly string[] | undefined,
  declared: readonly DeclaredLoosening[],
): boolean {
  return declared.some(
    (entry) =>
      entry.rule === rule &&
      (entry.files === undefined ||
        (files !== undefined &&
          files.length > 0 &&
          files.every((glob) => entry.files?.includes(glob) === true))) &&
      !isWeakerThan(rule, actual, entry.setting),
  );
}

function isWeakerThan(
  rule: string,
  actual: unknown,
  declared: unknown,
): boolean {
  const level = ruleSeverity(actual);
  const allowed = ruleSeverity(declared);
  if (allowed === 'off') return false;
  if (allowed === 'warn') return level !== 'warn' && level !== 'error';
  return allowed !== 'error' || isWeakenedRule(rule, actual, declared);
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
  if (TYPE_TEST_RULES.has(rule))
    return expectedOptions.length > 0 || !isTypeTestMarker(actualOptions);
  return true;
}

/** What `typeTestMarker` of `lintConfig()` sets: the name pattern and nothing else. */
function isTypeTestMarker(options: readonly unknown[]): boolean {
  const [first] = options;
  return (
    options.length === 1 &&
    isRecord(first) &&
    Object.keys(first).length === 1 &&
    typeof first.marker === 'string'
  );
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

const references = new Map<string, BaseReference>();

function presetReference(isWeb: boolean): BaseReference {
  const key = isWeb ? 'web' : 'base';
  const known = references.get(key);
  if (known !== undefined) return known;
  const reference = referenceOf(isWeb ? web() : base());
  references.set(key, reference);
  return reference;
}

function referenceOf(config: unknown): BaseReference {
  const flat = flattenLintConfig(config);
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
  return {
    plugins: flat.plugins ?? [],
    ignorePatterns: flat.ignorePatterns,
    activeRules,
    offOnPurpose,
    overrideRules,
    exemptions,
  };
}

interface DeclaredLoosening {
  readonly rule: string;
  /** Absent in an entry not made by `loosen()`; it then covers nothing. */
  readonly setting: unknown;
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
