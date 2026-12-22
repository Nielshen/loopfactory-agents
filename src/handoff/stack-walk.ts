/**
 * Finds the open PRs of a stack on the host: down through the PRs whose
 * head is the base branch, up through the one open PR based on the head,
 * both only while the PRs belong to the start PR's issue.
 */
import { DESCRIPTION } from '../host/code-host.ts';
import type { Description, DescriptionHost } from '../host/code-host.ts';
import { BodyError } from './sections.ts';
import {
  issueOf,
  listedStack,
  mergeStackOrder,
  sameIssue,
} from './stack-section.ts';

const MAX_STACK = 50;

/** The open PRs of `start`'s stack, bottom to top. */
export async function stackOf(
  start: Description,
  host: DescriptionHost,
  warn: (line: string) => void,
): Promise<Description[]> {
  const issue = issueOf(start.body);
  const inIssue = (pr: Description): boolean => {
    const own = issueOf(pr.body);
    if (sameIssue(own, issue)) return true;
    warn(
      `handoff: warning: stopped the stack at PR #${pr.number}, which belongs to issue #${own ?? ''}`,
    );
    return false;
  };
  const seen = new Set([start.number]);
  const below: Description[] = [];
  let current = start;
  while (current.baseRefName !== '' && seen.size < MAX_STACK) {
    const parent = await host.pullRequest(
      current.baseRefName,
      DESCRIPTION,
      'open',
    );
    if (parent?.state !== 'OPEN' || seen.has(parent.number) || !inIssue(parent))
      break;
    seen.add(parent.number);
    below.unshift(parent);
    current = parent;
  }
  const above: Description[] = [];
  current = start;
  while (current.headRefName !== '' && seen.size < MAX_STACK) {
    const children = await host.pullRequestsOnto(
      current.headRefName,
      DESCRIPTION,
    );
    if (children.length > 1)
      throw new BodyError(
        `${current.headRefName} has several open PRs on top (${children.map((child) => `#${child.number}`).join(', ')}); a stack is one line`,
      );
    const child = children[0];
    if (child === undefined || seen.has(child.number) || !inIssue(child)) break;
    seen.add(child.number);
    above.push(child);
    current = child;
  }
  return [...below, start, ...above];
}

/**
 * The stack's PR numbers, bottom to top. A merged PR's branch is gone and its
 * child was retargeted, so the walk cannot find it again: every PR a stack
 * section listed once is kept.
 */
export function stackOrder(open: readonly Description[]): number[] {
  let order: number[] = [];
  for (const pr of open) order = mergeStackOrder(order, listedStack(pr.body));
  return mergeStackOrder(
    order,
    open.map((pr) => pr.number),
  );
}
