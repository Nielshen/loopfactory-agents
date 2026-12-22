/**
 * Base rule: a CI run for a pull request must find the commit it compares
 * with. Without one the rules that read a change (`frozen`, `fixed-tests`,
 * `prompt-tdd`, `generated`, `interfaces`) can only say that they skipped
 * it, and the run would be green unread. Locally, on a push and in a merge
 * queue a missing base stays their notice.
 */
import { ciHost, forgejoBaseBranch } from '../host/ci.ts';
import { baseCommit, passed } from './shared.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'base';

export async function checkBase(
  root: string,
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  const fix = checkoutFix(env);
  if (fix === undefined || (await baseCommit(root, env)) !== undefined)
    return passed(RULE);
  const message = `no base commit in this pull request run, so nothing of the change is compared: ${fix}`;
  return { rule: RULE, findings: [{ message }], notices: [] };
}

/** What the checkout of a pull request run needs for a base; undefined for another run. */
function checkoutFix(
  env: Record<string, string | undefined>,
): string | undefined {
  const target = forgejoBaseBranch(env);
  if (target !== undefined)
    return `check out the full history (fetch-depth: 0) with origin/${target}; if the harness's check workflow ran this, move its pin to a release that does so`;
  return ciHost(env) === 'github' && env.GITHUB_EVENT_NAME === 'pull_request'
    ? 'check out the merge commit with its parents (fetch-depth: 2)'
    : undefined;
}
