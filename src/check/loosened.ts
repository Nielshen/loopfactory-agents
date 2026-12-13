/**
 * Loosened base rules (docs/plan/coding-standards.md, section 4.4): `check` prints every `loosen()`
 * of the repo's lint config with its reason on each run. The list is read
 * from the `settings.loopfactory.loosened` that `base()` writes, in the root
 * config only. It reports; detecting a loosening without `loosen()` comes
 * with build step 7.
 */
import { loadLintConfig } from './lint-config.ts';
import { isRecord, passed } from './shared.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'loosened';
export async function checkLoosened(root: string): Promise<RuleResult> {
  return passed(RULE, loosenings(await loadLintConfig(root)));
}

/** One line per loosening, through `extends`. */
export function loosenings(config: unknown): string[] {
  if (!isRecord(config)) return [];
  const inherited = Array.isArray(config.extends)
    ? config.extends.flatMap((parent: unknown) => loosenings(parent))
    : [];
  const settings = isRecord(config.settings)
    ? config.settings.loopfactory
    : undefined;
  const own =
    isRecord(settings) && Array.isArray(settings.loosened)
      ? settings.loosened
      : [];
  return [
    ...inherited,
    ...own.filter(isRecord).map((entry) => {
      const files = Array.isArray(entry.files)
        ? ` in ${entry.files.map(String).join(', ')}`
        : '';
      return `${String(entry.rule)} loosened${files}: ${String(entry.reason)}`;
    }),
  ];
}
