/**
 * The repo's root lint config, `oxlint.config.ts`, as `check` and the
 * step-down fixer read it. Workspace configs are not read yet.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { isRecord } from './shared.ts';

const CONFIG = 'oxlint.config.ts';

/** The default export of `oxlint.config.ts` under `root`, or `undefined` when there is none. */
export async function loadLintConfig(root: string): Promise<unknown> {
  const path = join(root, CONFIG);
  if (!existsSync(path)) return undefined;
  const loaded: unknown = await import(path);
  return isRecord(loaded) ? loaded.default : undefined;
}

/** The root rules of a config, through `extends` in order; later entries win. */
export function rootRules(config: unknown): Record<string, unknown> {
  if (!isRecord(config)) return {};
  const parents: unknown[] = Array.isArray(config.extends)
    ? config.extends
    : [];
  const rules: Record<string, unknown> = {};
  for (const parent of parents) Object.assign(rules, rootRules(parent));
  if (isRecord(config.rules)) Object.assign(rules, config.rules);
  return rules;
}
