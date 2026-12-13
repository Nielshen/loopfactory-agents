/**
 * The pull request numbers of `loopfactory metrics` (docs/plan/self-improvement.md, section 10),
 * from the PRs merged in a date range through `gh`: review rounds (with the
 * reviewer-agent runs `metrics/reviews.ts` finds), escaped
 * defects per cause (`fix:` PRs and their `Caused-by: #n` line) and
 * recommendations taken (`recommended: A`, `chosen: A` in the Findings).
 * Bodies and titles are read, never printed: only PR numbers and counts leave
 * this module.
 */
import { exec, isRecord } from '../check/shared.ts';
import { headedContent } from '../handoff/body-check.ts';

/** A Conventional Commit `fix` header: `fix`, `fix(scope)`, `fix!`. */
const FIX_TITLE = /^fix(?:\([^)]*\))?!?:/;
/** A whole `Caused-by:` line; group 1 is its value. */
const CAUSED_BY_LINE = /^[ \t]*Caused-by:[ \t]*(.*?)[ \t]*$/gim;
const PR_REF = /^#(\d+)$/;
const RECOMMENDED = /\brecommended:\s*`?([\w.-]+)/i;
const CHOSEN = /\bchosen:\s*`?([\w.-]+)/i;
/**
 * One search page of merged PRs: only the fields the numbers need. A search
 * instead of `gh pr list --json commits`, whose commit authors overrun the
 * GraphQL node limit on a hundred PRs.
 */
const QUERY = `query($q: String!, $endCursor: String) {
  search(query: $q, type: ISSUE, first: 50, after: $endCursor) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      number title body headRefName author { login }
      reviews(first: 100) { nodes { author { login } submittedAt } }
      commits(first: 100) { nodes { commit { committedDate } } }
    } }
  }
}`;

/** The value of `Caused-by:` that says the causing PR is not known. */
export const UNKNOWN_CAUSE = 'unknown';

/**
 * The PRs merged from `since` to `until` (UTC days, both included), through
 * `gh api graphql` in `cwd`: in its repo, or in `repo` (`owner/name`).
 */
export async function mergedPullRequests(
  range: DayRange,
  options: GhOptions,
): Promise<MergedPr[]> {
  const repo = options.repo ?? '{owner}/{repo}';
  const result = await exec(
    [
      'gh',
      'api',
      'graphql',
      '--paginate',
      '-F',
      `q=repo:${repo} is:pr is:merged merged:${range.since}..${range.until}`,
      '-f',
      `query=${QUERY}`,
      '--jq',
      '.data.search.nodes[]',
    ],
    {
      cwd: options.cwd,
      ...(options.env === undefined ? {} : { env: options.env }),
    },
  );
  if (result.code !== 0)
    throw new GhError(`gh api graphql failed (exit ${result.code})`);
  return result.stdout
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line): unknown => JSON.parse(line))
    .map(toMergedPr)
    .toSorted((a, b) => a.number - b.number);
}

/** Whether a PR title is a Conventional Commit `fix` header. */
export function isFixTitle(title: string): boolean {
  return FIX_TITLE.test(title);
}

/**
 * The causes a fix PR names in its `Caused-by:` lines: PR numbers, or
 * `UNKNOWN_CAUSE`; empty when it has no valid line. One line may list
 * several PRs (`Caused-by: #12, #14`).
 */
export function causes(body: string): Cause[] {
  const found: Cause[] = [];
  for (const match of body.matchAll(CAUSED_BY_LINE)) {
    const value = (match[1] ?? '').replaceAll('`', '').trim();
    if (value.toLowerCase() === UNKNOWN_CAUSE) {
      found.push(UNKNOWN_CAUSE);
      continue;
    }
    const refs = value.split(/\s*,\s*/).map((part) => PR_REF.exec(part)?.[1]);
    if (refs.length === 0 || refs.some((ref) => ref === undefined)) continue;
    for (const ref of refs) found.push(Number(ref));
  }
  return [...new Set(found)];
}

/**
 * Review rounds of a PR: its GitHub reviews by others than the author and
 * `agentRuns`, the times of the reviewer-agent runs on its branch (reviews
 * often run as subagents and leave no GitHub review). Reviews with no commit
 * between them are one round. And the commits after the first review.
 */
export function reviewRounds(
  pr: MergedPr,
  agentRuns: readonly number[] = [],
): Rounds {
  const reviews = [
    ...pr.reviews
      .filter((review) => review.author !== pr.author)
      .map((review) => review.submittedAt),
    ...agentRuns,
  ].toSorted((a, b) => a - b);
  let rounds = 0;
  let previous: number | undefined;
  for (const time of reviews) {
    const since = previous;
    if (
      since === undefined ||
      pr.commits.some((commit) => commit > since && commit <= time)
    )
      rounds += 1;
    previous = time;
  }
  const first = reviews[0];
  return {
    rounds,
    commitsAfterFirstReview:
      first === undefined
        ? 0
        : pr.commits.filter((commit) => commit > first).length,
  };
}

/**
 * The owner decisions in a PR's Findings: each line with `recommended: X`
 * counts as taken when its `chosen:` is X, not taken when it differs, and
 * open without a `chosen:`.
 */
export function recommendations(body: string): Recommendations {
  const counts = { taken: 0, notTaken: 0, open: 0 };
  const findings = headedContent(body, 'Findings') ?? '';
  for (const line of findings.split('\n')) {
    const recommended = RECOMMENDED.exec(line)?.[1];
    if (recommended === undefined) continue;
    const chosen = CHOSEN.exec(line)?.[1];
    if (chosen === undefined) counts.open += 1;
    else if (chosen.toLowerCase() === recommended.toLowerCase())
      counts.taken += 1;
    else counts.notTaken += 1;
  }
  return counts;
}

function toMergedPr(value: unknown): MergedPr {
  if (!isRecord(value) || typeof value.number !== 'number')
    throw new GhError('gh returned a PR without a number');
  return {
    number: value.number,
    title: typeof value.title === 'string' ? value.title : '',
    body: typeof value.body === 'string' ? value.body : '',
    branch: typeof value.headRefName === 'string' ? value.headRefName : '',
    author: login(value.author),
    reviews: nodes(value.reviews).flatMap((review: unknown) => {
      if (!isRecord(review)) return [];
      const time = timeOf(review.submittedAt);
      return time === undefined
        ? []
        : [{ author: login(review.author), submittedAt: time }];
    }),
    commits: nodes(value.commits).flatMap((node: unknown) => {
      const commit = isRecord(node) ? node.commit : undefined;
      const time = isRecord(commit) ? timeOf(commit.committedDate) : undefined;
      return time === undefined ? [] : [time];
    }),
  };
}

/** The `nodes` of a GraphQL connection; empty when it is missing. */
function nodes(connection: unknown): unknown[] {
  return isRecord(connection) && Array.isArray(connection.nodes)
    ? connection.nodes
    : [];
}

function login(author: unknown): string | undefined {
  return isRecord(author) && typeof author.login === 'string'
    ? author.login
    : undefined;
}

function timeOf(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : time;
}

/** `gh` could not list the PRs; the message holds no PR text. */
export class GhError extends Error {}

/** A PR number, or `UNKNOWN_CAUSE`. */
export type Cause = number | typeof UNKNOWN_CAUSE;

/** UTC days, `YYYY-MM-DD`, both included. */
export interface DayRange {
  since: string;
  until: string;
}

export interface GhOptions {
  cwd: string;
  env?: Record<string, string | undefined>;
  repo?: string;
}

/** A merged PR as `gh` lists it, times in ms. */
export interface MergedPr {
  number: number;
  title: string;
  body: string;
  branch: string;
  author: string | undefined;
  reviews: Review[];
  commits: number[];
}

/** A review by someone, time in ms. */
interface Review {
  author: string | undefined;
  submittedAt: number;
}

export interface Rounds {
  rounds: number;
  commitsAfterFirstReview: number;
}

export interface Recommendations {
  taken: number;
  notTaken: number;
  open: number;
}
