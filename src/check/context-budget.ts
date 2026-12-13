/**
 * Context budget (docs/plan/self-improvement.md, section 10): red when the
 * baseline context of `loopfactory context` is above the `contextBudget` of
 * `harness.config.ts`, in characters. Without a budget it only reports the
 * total.
 */
import {
  contextDirs,
  estimateTokens,
  measureContext,
  readBudget,
  totalChars,
} from '../context/measure.ts';
import type { ContextDirs } from '../context/measure.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'context-budget';

export async function checkContextBudget(
  root: string,
  dirs?: ContextDirs,
): Promise<RuleResult> {
  const budget = await readBudget(root);
  const total = totalChars(
    await measureContext(dirs ?? (await contextDirs(root))),
  );
  const measured = `${total} characters (~${estimateTokens(total)} tokens)`;
  if (budget === undefined)
    return {
      rule: RULE,
      findings: [],
      notices: [`baseline ${measured}; no contextBudget set`],
    };
  if (total <= budget)
    return {
      rule: RULE,
      findings: [],
      notices: [`baseline ${measured} of ${budget}`],
    };
  return {
    rule: RULE,
    findings: [
      {
        file: 'harness.config.ts',
        message: `baseline ${measured} is above the contextBudget of ${budget}; shrink a description or raise the budget (\`loopfactory context\` lists the items)`,
      },
    ],
    notices: [],
  };
}
