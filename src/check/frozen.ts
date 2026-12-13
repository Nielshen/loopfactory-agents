/**
 * Frozen-test rule (ADR 0005): a file under `acceptance/` that is already on
 * the base branch is frozen. Changing one needs the code owner's review, which
 * the ruleset enforces; `check` names every changed or deleted frozen file in
 * a notice, so the reviewer sees it. It never turns `check` red.
 */
import { baseCommit, exec } from './shared.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'frozen';
const FROZEN_DIR = 'acceptance/';

export async function checkFrozen(
  root: string,
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  const base = await baseCommit(root, env);
  if (base === undefined)
    return {
      rule: RULE,
      findings: [],
      notices: ['no base branch found: frozen files not compared, skipped'],
    };
  const diff = await exec(
    [
      'git',
      'diff',
      '--name-only',
      '--no-renames',
      '--diff-filter=MD',
      base,
      '--',
      FROZEN_DIR,
    ],
    {
      cwd: root,
    },
  );
  const changed = diff.stdout.split('\n').filter((file) => file !== '');
  const notices = changed.map(
    (file) => `frozen file changed: ${file} (needs the code owner's review)`,
  );
  return { rule: RULE, findings: [], notices };
}
