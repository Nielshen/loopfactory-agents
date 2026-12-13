/**
 * Caused-by rule (docs/plan/self-improvement.md, section 10): a pull request whose title is a
 * `fix` header names the PR that let the defect through, in a whole line
 * `Caused-by: #123` (several: `Caused-by: #12, #14`), or says
 * `Caused-by: unknown`. `loopfactory metrics` counts escaped defects per
 * cause from these lines.
 *
 * Title and body come from the same sources as the `pr-title` and `pr-body`
 * rules; without either the rule is skipped with a notice.
 */
import { causes, isFixTitle } from '../metrics/github.ts';
import { prBody } from './pr-body.ts';
import { passed } from './shared.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'caused-by';

export async function checkCausedBy(
  title: string | undefined,
  root: string,
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  if (title === undefined)
    return passed(RULE, ['no pull request title: skipped']);
  if (!isFixTitle(title)) return passed(RULE);
  const found = await prBody(root, env);
  if (found === undefined)
    return passed(RULE, ['no pull request body: skipped']);
  return causedByResult(found.body);
}

/** The rule's result for the body of a `fix` PR. */
export function causedByResult(body: string): RuleResult {
  if (causes(body).length > 0) return passed(RULE);
  return {
    rule: RULE,
    findings: [
      {
        message:
          'a fix PR names the PR that caused the defect: add a line "Caused-by: #<n>" (or "Caused-by: unknown")',
      },
    ],
    notices: [],
  };
}
