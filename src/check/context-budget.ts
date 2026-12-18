/**
 * Context budget (docs/plan/self-improvement.md, section 10): red when the
 * baseline context of `loopfactory context` is above the `contextBudget` of
 * `harness.config.ts`, in characters. Without a budget it only reports the
 * total. A skill, agent or command whose frontmatter does not parse, even
 * after the repair Claude Code tries, is red too: Claude Code drops that
 * frontmatter, and the count would hide it.
 */
import {
  contextDirs,
  estimateTokens,
  measureContext,
  readBudget,
  totalChars,
} from '../context/measure.ts';
import type { ContextDirs } from '../context/measure.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'context-budget';

export async function checkContextBudget(
  root: string,
  dirs?: ContextDirs,
): Promise<RuleResult> {
  const budget = await readBudget(root);
  const items = await measureContext(dirs ?? (await contextDirs(root)));
  const invalid: Finding[] = items.flatMap((item) =>
    item.problem === undefined
      ? []
      : [{ file: item.path, message: `${item.name}: ${item.problem}` }],
  );
  const total = totalChars(items);
  const measured = `${total} characters (~${estimateTokens(total)} tokens)`;
  if (budget === undefined)
    return {
      rule: RULE,
      findings: invalid,
      notices: [`baseline ${measured}; no contextBudget set`],
    };
  if (total <= budget)
    return {
      rule: RULE,
      findings: invalid,
      notices: [`baseline ${measured} of ${budget}`],
    };
  return {
    rule: RULE,
    findings: [
      ...invalid,
      {
        file: 'harness.config.ts',
        message: `baseline ${measured} is above the contextBudget of ${budget}; shrink a description or raise the budget (\`loopfactory context\` lists the items)`,
      },
    ],
    notices: [],
  };
}
