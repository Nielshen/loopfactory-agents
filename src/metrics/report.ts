/**
 * The tables of `loopfactory metrics`: review rounds, escaped defects per
 * cause, recommendations taken, tokens per task and the prompt-cache hit
 * rate per repo, day, session and agent type. Pure code; names and numbers
 * only.
 */
import {
  UNKNOWN_CAUSE,
  causes,
  isFixTitle,
  recommendations,
  reviewRounds,
} from './github.ts';
import type { MergedPr } from './github.ts';
import type { TokenEvent } from './tokens.ts';

const TOP_SESSIONS = 10;
const NUMBER = new Intl.NumberFormat('en-US');

/**
 * Review rounds per reviewed PR, with the count of PRs never reviewed;
 * `agentRuns` gives the times of the reviewer-agent runs of a PR.
 */
export function reviewSection(
  prs: readonly MergedPr[],
  agentRuns: (pr: MergedPr) => readonly number[] = () => [],
): string[] {
  const rows = prs
    .map((pr) => ({ number: pr.number, ...reviewRounds(pr, agentRuns(pr)) }))
    .filter((row) => row.rounds > 0);
  const lines = [
    `Review rounds per PR (${prs.length} merged, ${rows.length} reviewed)`,
  ];
  if (rows.length === 0) return [...lines, '  none reviewed'];
  const total = rows.reduce((sum, row) => sum + row.rounds, 0);
  return [
    ...lines,
    ...table(
      ['PR', 'rounds', 'commits after first review'],
      rows.map((row) => [
        `#${row.number}`,
        String(row.rounds),
        String(row.commitsAfterFirstReview),
      ]),
    ),
    `  mean ${(total / rows.length).toFixed(1)} rounds per reviewed PR`,
  ];
}

/**
 * Merged `fix:` PRs grouped by the PR their `Caused-by:` line names; a fix
 * without the line counts as "missing", `Caused-by: unknown` as "unknown".
 */
export function defectSection(prs: readonly MergedPr[]): string[] {
  const fixes = prs.filter((pr) => isFixTitle(pr.title));
  const byCause = new Map<string, number[]>();
  for (const fix of fixes) {
    const found = causes(fix.body);
    const keys =
      found.length === 0
        ? ['missing']
        : found.map((cause) =>
            cause === UNKNOWN_CAUSE ? UNKNOWN_CAUSE : `#${cause}`,
          );
    for (const key of keys)
      byCause.set(key, [...(byCause.get(key) ?? []), fix.number]);
  }
  const lines = [`Escaped defects per cause (${fixes.length} fix PRs)`];
  if (fixes.length === 0) return [...lines, '  none'];
  const rows = [...byCause]
    .toSorted(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .map(([cause, numbers]) => [
      cause,
      numbers.map((number) => `#${number}`).join(' '),
      String(numbers.length),
    ]);
  return [...lines, ...table(['caused by', 'fix PRs', 'fixes'], rows, 2)];
}

/** Owner decisions in the Findings: recommendation taken, not taken, open. */
export function recommendationSection(prs: readonly MergedPr[]): string[] {
  let taken = 0;
  let open = 0;
  const notTaken: string[] = [];
  for (const pr of prs) {
    const counts = recommendations(pr.body);
    taken += counts.taken;
    open += counts.open;
    for (let index = 0; index < counts.notTaken; index += 1)
      notTaken.push(`#${pr.number}`);
  }
  const decided = taken + notTaken.length;
  return [
    'Recommendation taken (owner decisions in the Findings)',
    `  taken ${taken} of ${decided}${decided === 0 ? '' : ` (${percent(taken, decided)})`}, open ${open}`,
    ...(notTaken.length === 0
      ? []
      : [`  not taken in ${[...new Set(notTaken)].join(' ')}`]),
  ];
}

/**
 * Tokens per task: per repo and branch, largest first, with the merged PR
 * of that branch when `prOf` knows it.
 */
export function taskSection(
  events: readonly TokenEvent[],
  repoOf: (cwd: string) => string,
  prOf: (repo: string, branch: string) => number | undefined,
): string[] {
  const groups = group(events, (event) => {
    const repo = repoOf(event.cwd);
    return `${repo}\t${event.branch}`;
  });
  const rows = [...groups]
    .toSorted(([, a], [, b]) => total(b) - total(a))
    .map(([key, sum]) => {
      const [repo = '', branch = ''] = key.split('\t');
      const pr = prOf(repo, branch);
      return [
        repo,
        branch,
        pr === undefined ? '' : `#${pr}`,
        count(total(sum)),
        count(sum.output),
        hitRate(sum),
      ];
    });
  return [
    'Tokens per task (repo and branch)',
    ...(rows.length === 0
      ? ['  none']
      : table(
          ['repo', 'branch', 'PR', 'tokens', 'output', 'cache hit'],
          rows,
          3,
        )),
  ];
}

/**
 * The prompt-cache hit rate (cache read / all input) with cache read, cache
 * write and uncached input, in total and per repo, day, session (the
 * largest `TOP_SESSIONS`) and agent type.
 */
export function cacheSection(
  events: readonly TokenEvent[],
  repoOf: (cwd: string) => string,
): string[] {
  const all = sumOf(events);
  const lines = [
    `Prompt-cache hit rate: ${hitRate(all)} (cache read ${count(all.cacheRead)}, cache write ${count(all.cacheWrite)}, uncached ${count(all.uncached)}, output ${count(all.output)}, ${count(all.replies)} replies)`,
  ];
  if (events.length === 0) return lines;
  const byInput = (rows: [string, Sum][]): [string, Sum][] =>
    rows.toSorted(([, a], [, b]) => input(b) - input(a));
  const parts: [string, [string, Sum][]][] = [
    ['repo', byInput([...group(events, (event) => repoOf(event.cwd))])],
    [
      'day',
      [...group(events, (event) => event.day)].toSorted(([a], [b]) =>
        a.localeCompare(b),
      ),
    ],
    [
      'session',
      byInput([
        ...group(events, (event) => `${event.session} ${repoOf(event.cwd)}`),
      ]).slice(0, TOP_SESSIONS),
    ],
    ['agent type', byInput([...group(events, (event) => event.agent)])],
  ];
  for (const [name, rows] of parts)
    lines.push(
      '',
      `  per ${name}${name === 'session' ? ` (largest ${TOP_SESSIONS})` : ''}`,
      ...table(
        [name, 'cache hit', 'cache read', 'cache write', 'uncached', 'output'],
        rows.map(([key, sum]) => [
          key,
          hitRate(sum),
          count(sum.cacheRead),
          count(sum.cacheWrite),
          count(sum.uncached),
          count(sum.output),
        ]),
      ).map((line) => `  ${line}`),
    );
  return lines;
}

/** `cacheRead / (cacheRead + cacheWrite + uncached)`, as a percent, or `-`. */
function hitRate(sum: Sum): string {
  return input(sum) === 0 ? '-' : percent(sum.cacheRead, input(sum));
}

/** The token counts of `events` added up. */
function sumOf(events: readonly TokenEvent[]): Sum {
  const sum = emptySum();
  for (const event of events) add(sum, event);
  return sum;
}

function group(
  events: readonly TokenEvent[],
  keyOf: (event: TokenEvent) => string,
): Map<string, Sum> {
  const groups = new Map<string, Sum>();
  for (const event of events) {
    const key = keyOf(event);
    const sum = groups.get(key) ?? emptySum();
    add(sum, event);
    groups.set(key, sum);
  }
  return groups;
}

function add(sum: Sum, event: TokenEvent): void {
  sum.uncached += event.uncached;
  sum.cacheWrite += event.cacheWrite;
  sum.cacheRead += event.cacheRead;
  sum.output += event.output;
  sum.replies += 1;
}

function emptySum(): Sum {
  return { uncached: 0, cacheWrite: 0, cacheRead: 0, output: 0, replies: 0 };
}

function total(sum: Sum): number {
  return input(sum) + sum.output;
}

function input(sum: Sum): number {
  return sum.uncached + sum.cacheWrite + sum.cacheRead;
}

function percent(part: number, whole: number): string {
  return `${((part / whole) * 100).toFixed(1)} %`;
}

function count(value: number): string {
  return NUMBER.format(value);
}

/** The first `left` columns left-aligned, the numbers right-aligned, two spaces of indent. */
function table(
  header: readonly string[],
  rows: readonly string[][],
  left = 1,
): string[] {
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => (row[column] ?? '').length)),
  );
  const format = (row: readonly string[]): string =>
    `  ${row
      .map((cell, column) => {
        const width = widths[column] ?? 0;
        return column < left ? cell.padEnd(width) : cell.padStart(width);
      })
      .join('  ')}`.trimEnd();
  return [format(header), ...rows.map(format)];
}

/** Token counts added up over replies. */
interface Sum {
  uncached: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
  replies: number;
}
