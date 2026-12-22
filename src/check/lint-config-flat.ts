/** An Oxlint config as one flat value: `extends` merged, rule names normalised, the settings of `config/oxlint.ts` read. */
import type { Restriction, Zone } from '../../config/oxlint-helpers.ts';
import { isRecord } from './shared.ts';

const RULE_ALIASES: readonly (readonly [string, string])[] = [
  ['@typescript-eslint/', 'typescript/'],
  ['typescript-eslint/', 'typescript/'],
  ['eslint/', ''],
  ['import-x/', 'import/'],
  ['jsx-a11y-x/', 'jsx-a11y/'],
  ['jsx_a11y/', 'jsx-a11y/'],
  ['react-hooks/', 'react/'],
  ['n/', 'node/'],
];

/** A config with its `extends` merged and its rule names normalised. */
export function flattenLintConfig(config: unknown): FlatLintConfig {
  const flat: {
    plugins: string[] | undefined;
    jsPlugins: string[] | undefined;
    ignorePatterns: string[];
    options: Record<string, unknown>;
    categories: Record<string, unknown>;
    rules: Record<string, unknown>;
    overrides: LintOverride[];
    duplicates: string[];
    rawDeclared: unknown[];
    preset: string | undefined;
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
    duplicates: [],
    rawDeclared: [],
    preset: undefined,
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
    flat.duplicates.push(...inherited.duplicates);
    flat.rawDeclared.push(...inherited.rawDeclared);
    flat.preset ??= inherited.preset;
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
  if (isRecord(config.rules)) {
    Object.assign(flat.rules, normalizeRuleMap(config.rules));
    flat.duplicates.push(...duplicateRules(config.rules));
  }
  for (const override of Array.isArray(config.overrides)
    ? config.overrides
    : []) {
    if (!isRecord(override)) continue;
    if (isRecord(override.rules))
      flat.duplicates.push(...duplicateRules(override.rules));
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
    if (typeof settings.preset === 'string') flat.preset = settings.preset;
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

export function normalizeRuleMap(
  rules: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};
  for (const [rule, setting] of Object.entries(rules))
    normalized[normalizeRuleName(rule)] = setting;
  return normalized;
}

/** The rules one map names twice, under two spellings. */
function duplicateRules(rules: Readonly<Record<string, unknown>>): string[] {
  const names = Object.keys(rules).map(normalizeRuleName);
  return names.filter((name, index) => names.indexOf(name) !== index);
}

/** The name `base()` uses for a rule that has other prefixes too; oxlint knows more spellings (`resolvedLintFindings`). */
export function normalizeRuleName(rule: string): string {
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

export function ruleSeverity(
  setting: unknown,
): 'off' | 'warn' | 'error' | 'unknown' {
  const raw: unknown = Array.isArray(setting) ? setting[0] : setting;
  if (raw === 'off' || raw === 'allow' || raw === 0) return 'off';
  if (raw === 'warn' || raw === 1) return 'warn';
  if (raw === 'error' || raw === 'deny' || raw === 2) return 'error';
  return 'unknown';
}

export interface FlatLintConfig {
  readonly plugins: readonly string[] | undefined;
  readonly jsPlugins: readonly string[] | undefined;
  readonly ignorePatterns: readonly string[];
  readonly options: Readonly<Record<string, unknown>>;
  readonly categories: Readonly<Record<string, unknown>>;
  readonly rules: Readonly<Record<string, unknown>>;
  readonly overrides: readonly LintOverride[];
  /** Rules that one map names twice; which setting wins is not ours to guess. */
  readonly duplicates: readonly string[];
  /** The preset the config was built with, `web` or none. */
  readonly preset: string | undefined;
  readonly rawDeclared: readonly unknown[];
  readonly restricted: readonly Restriction[];
  readonly zones: readonly Zone[];
}

export interface LintOverride {
  readonly files: readonly string[];
  readonly rules: Readonly<Record<string, unknown>>;
  readonly plugins?: readonly string[];
  readonly jsPlugins?: readonly string[];
}
