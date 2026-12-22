/**
 * The root lint config as Oxlint itself resolves it (`--print-config`),
 * compared with the default export that `loosened` reads. Oxlint accepts
 * more names for a rule than this repo knows (`no-null` for
 * `unicorn/no-null`, `typescript/no-unused-vars` for `no-unused-vars`), and
 * a config is a program, which need not answer every caller alike: a
 * difference between the two is a finding. A config made to deceive can
 * still tell this call from a lint run; that is left to the review.
 */
import { base } from '../../config/oxlint.ts';
import {
  flattenLintConfig,
  normalizeRuleName,
  ruleSeverity,
} from './lint-config-flat.ts';
import type { FlatLintConfig } from './lint-config-flat.ts';
import { exec, isRecord, toolBin } from './shared.ts';
import type { Finding } from './shared.ts';

const CONFIG_FILE = 'oxlint.config.ts';
const TIMEOUT_MS = 30_000;

/** Every rule setting that Oxlint reads differently from the loaded config. */
export async function resolvedLintFindings(
  root: string,
  config: unknown,
): Promise<Finding[]> {
  const printed = await oxlintJson(root, ['--print-config']);
  return isRecord(printed)
    ? differences(flattenLintConfig(config), flattenLintConfig(printed))
    : [finding('oxlint cannot resolve this config (--print-config)')];
}

/** The rules the `correctness` category switches on without naming them. */
export async function categoryRules(
  root: string,
): Promise<ReadonlySet<string>> {
  const rules = await oxlintJson(root, ['--rules', '--format=json']);
  if (!Array.isArray(rules)) throw new Error('oxlint lists no rules');
  const plugins = new Set(['eslint', ...(base().plugins ?? [])]);
  return new Set(
    rules
      .filter(isRecord)
      .filter(
        ({ category, scope }) =>
          category === 'correctness' && plugins.has(String(scope)),
      )
      .map(({ scope, value }) =>
        normalizeRuleName(`${String(scope)}/${String(value)}`),
      ),
  );
}

async function oxlintJson(
  root: string,
  args: readonly string[],
): Promise<unknown> {
  const result = await exec(
    [process.execPath, toolBin('oxlint', 'oxlint'), ...args],
    { cwd: root, timeoutMs: TIMEOUT_MS },
  );
  try {
    return JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
}

function differences(
  loaded: FlatLintConfig,
  printed: FlatLintConfig,
): Finding[] {
  const root = ruleDifferences(loaded.rules, printed.rules).map((rule) =>
    finding(
      `oxlint resolves rule ${rule} differently from what this config says; name it once, as ${rule}`,
    ),
  );
  if (loaded.overrides.length !== printed.overrides.length)
    return [
      ...root,
      finding(
        `oxlint sees ${printed.overrides.length} overrides where this config has ${loaded.overrides.length}; export the same config to every caller`,
      ),
    ];
  return [
    ...root,
    ...loaded.overrides.flatMap((override, index) => {
      const other = printed.overrides[index];
      const files = override.files.join(', ');
      if (!sameFiles(override.files, other?.files ?? []))
        return [
          finding(
            `oxlint reads the override for ${files} as one for ${(other?.files ?? []).join(', ')}; write the patterns that way, and export the same config to every caller`,
          ),
        ];
      return ruleDifferences(override.rules, other?.rules ?? {}).map((rule) =>
        finding(
          `oxlint resolves rule ${rule} for ${files} differently from what this config says; name it once, as ${rule}`,
        ),
      );
    }),
  ];
}

function sameFiles(
  loaded: readonly string[],
  printed: readonly string[],
): boolean {
  return (
    loaded.length === printed.length &&
    loaded.every(
      (glob, index) =>
        printed[index] === glob || printed[index] === asPrinted(glob),
    )
  );
}

// Oxlint's form of a file pattern: `./a.ts` becomes `a.ts`, `a.ts` becomes `**/a.ts`.
function asPrinted(glob: string): string {
  if (glob.startsWith('./')) return glob.slice(2);
  return glob.includes('/') ? glob : `**/${glob}`;
}

/** A rule only Oxlint names is a default: on, without options. */
function ruleDifferences(
  loaded: Readonly<Record<string, unknown>>,
  printed: Readonly<Record<string, unknown>>,
): string[] {
  return Object.entries(printed)
    .filter(([rule, setting]) =>
      loaded[rule] === undefined
        ? comparable(setting) !== comparable('error')
        : comparable(loaded[rule]) !== comparable(setting),
    )
    .map(([rule]) => rule);
}

/** A setting with one spelling of its level and its keys in order. */
function comparable(setting: unknown): string {
  const options: unknown[] = Array.isArray(setting) ? setting.slice(1) : [];
  return JSON.stringify([ruleSeverity(setting), ...options].map(sorted));
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, sorted(item)]),
  );
}

function finding(message: string): Finding {
  return { file: CONFIG_FILE, message };
}
