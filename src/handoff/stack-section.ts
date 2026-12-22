/**
 * The stack section of a PR body: the issue and plan links, then every PR of
 * the stack from the bottom to the top. Only the top PR closes the issue
 * (its body says `Closes #N`); every PR below names it `Part of #N`. Pure code.
 */
import { closingKeywordProblems } from './closing-keywords.ts';
import {
  closingIssueNumbers,
  partOfIssueNumbers,
  readSection,
  removeSection,
  sectionStarts,
  upsertSection,
} from './sections.ts';

const STACK_SECTION = 'stack';

const HANDOFF_START = /^<!-- handoff:start -->\r?$/m;

/**
 * The numbers of `pr`'s stack section, unless it does not name `pr` itself:
 * then it was copied from the body of another stack.
 */
export function ownStack(pr: {
  readonly number: number;
  readonly body: string;
}): number[] {
  const listed = listedStack(pr.body);
  return listed.includes(pr.number) ? listed : [];
}

/** PR numbers listed in a body's stack section, in their order. */
export function listedStack(body: string): number[] {
  let section: string | undefined;
  try {
    section = readSection(body, STACK_SECTION);
  } catch {
    return [];
  }
  return [...(section ?? '').matchAll(/^\d+\. (?:\*\*)?#(\d+)\b/gm)].map(
    (match) => Number(match[1]),
  );
}

/**
 * `order` with the numbers of `next` it lacks, each placed after the number
 * before it in `next` (or before the first known one); nothing is dropped.
 */
export function mergeStackOrder(
  order: readonly number[],
  next: readonly number[],
): number[] {
  const merged = [...order];
  let previous: number | undefined;
  for (const number of next) {
    if (!merged.includes(number)) {
      const known = next.find((entry) => merged.includes(entry));
      const at =
        previous === undefined
          ? known === undefined
            ? merged.length
            : merged.indexOf(known)
          : merged.indexOf(previous) + 1;
      merged.splice(at, 0, number);
    }
    previous = number;
  }
  return merged;
}

/**
 * The stack section of one PR, `current` in bold. GitHub renders each `#N`
 * with its title and state, so merged PRs simply stay listed.
 */
export function renderStack(
  stack: readonly number[],
  current: number,
  links: StackLinks,
): string {
  const head = [
    ...(links.issue === undefined
      ? []
      : [`${links.top ? 'Issue:' : 'Part of'} #${links.issue}`]),
    ...(links.plan === undefined ? [] : [`Plan: \`${links.plan}\``]),
  ];
  return [
    '### Stack',
    '',
    ...(head.length === 0 ? [] : [...head, '']),
    'Pull requests of this stack, bottom (merges first) to top:',
    '',
    ...stack.map(
      (number, index) =>
        `${index + 1}. ${number === current ? `**#${number}** ← this PR` : `#${number}`}`,
    ),
  ].join('\n');
}

/**
 * The body with the stack section directly after the `## Summary` section:
 * inserted there or moved there. Without a Summary the section is replaced
 * in place or goes before the handoff.
 */
export function placeStack(body: string, block: string): string {
  const rest = removeSection(body, STACK_SECTION);
  const starts = sectionStarts(rest);
  const summary = starts.findIndex((match) => /^## Summary\b/.test(match[0]));
  if (summary < 0)
    return upsertSection(body, STACK_SECTION, block, { before: HANDOFF_START });
  const next = starts[summary + 1];
  if (next === undefined) return `${rest.trimEnd()}\n\n${block.trim()}`;
  return `${rest.slice(0, next.index)}${block.trim()}\n\n${rest.slice(next.index)}`;
}

/**
 * The closing-keyword problems of `after` that `before` does not have yet,
 * compared without line numbers, so a write that only moves an old problem
 * adds none.
 */
export function newClosingProblems(
  before: string,
  after: string,
  closes: boolean,
): string[] {
  const key = (problem: string): string =>
    problem.replace(/ on line \d+ /, ' ');
  const known = new Map<string, number>();
  for (const problem of closingKeywordProblems([before], { closes }))
    known.set(key(problem), (known.get(key(problem)) ?? 0) + 1);
  return closingKeywordProblems([after], { closes }).filter((problem) => {
    const left = known.get(key(problem)) ?? 0;
    known.set(key(problem), left - 1);
    return left <= 0;
  });
}

/** The issue a PR works on: its first `Part of #N` or closing keyword. */
export function issueOf(body: string): number | undefined {
  return partOfIssueNumbers([body])[0] ?? closingIssueNumbers([body])[0];
}

/** Two PRs belong to the same issue unless both name one and they differ. */
export function sameIssue(
  first: number | undefined,
  second: number | undefined,
): boolean {
  return first === undefined || second === undefined || first === second;
}

export interface StackLinks {
  readonly issue: number | undefined;
  /** The plan file, repo-relative. */
  readonly plan: string | undefined;
  /** The top PR closes the issue; every PR below is `Part of` it. */
  readonly top: boolean;
}
