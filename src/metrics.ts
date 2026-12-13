/**
 * `loopfactory metrics` (docs/plan/self-improvement.md, section 10): the numbers of normal work
 * for a date range.
 *
 *   loopfactory metrics [--days <n> | --since <YYYY-MM-DD> [--until <YYYY-MM-DD>]]
 *                       [--repo <owner/name>] [--projects <dir>]
 *
 * From the PRs merged in the range (`gh`, in this repo or `--repo`): review
 * rounds per PR (GitHub reviews and the reviewer-agent runs the transcripts
 * show on the PR's branch), escaped defects per cause (`fix:` PRs and their
 * `Caused-by: #n` line) and recommendations taken (the Findings). From the
 * Claude Code session transcripts on this machine (`--projects`, else
 * `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`, subagent
 * transcripts included): tokens per task (repo and branch) and the
 * prompt-cache hit rate per repo, day, session and agent type. The range is
 * in UTC days, both ends included; the default is the last 28 days.
 *
 * Only names and numbers are printed: no transcript text, no PR title or
 * body. A transcript that cannot be read is skipped and counted, never named.
 *
 * Exit codes: 0 report printed; 1 `gh` or the run failed (the transcript
 * tables still print when `gh` fails); 2 usage error.
 */
import type { Io } from './check.ts';
import { GhError, mergedPullRequests } from './metrics/github.ts';
import type { DayRange, MergedPr } from './metrics/github.ts';
import {
  cacheSection,
  defectSection,
  recommendationSection,
  reviewSection,
  taskSection,
} from './metrics/report.ts';
import { scanReviewRuns } from './metrics/reviews.ts';
import { scanTokens } from './metrics/tokens.ts';
import { errorCode, projectsDir } from './usage.ts';
import { repoResolver } from './usage/repo.ts';
import { transcriptFiles } from './usage/transcript.ts';

const USAGE =
  'usage: loopfactory metrics [--days <n> | --since <YYYY-MM-DD> [--until <YYYY-MM-DD>]] [--repo <owner/name>] [--projects <dir>]';
const DEFAULT_DAYS = 28;
const MAX_DAYS = 3650;
const MS_PER_DAY = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const GH_REPO = /^[\w.-]+\/[\w.-]+$/;

export async function metrics(
  args: readonly string[],
  io: Io,
  env: Record<string, string | undefined> = process.env,
  now = new Date(),
): Promise<number> {
  const options = parseMetricsArgs(args, now);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  try {
    return await run(options, io, env);
  } catch (error) {
    io.error(`metrics: failed (${errorCode(error)})`);
    return 1;
  }
}

async function run(
  options: MetricsOptions,
  io: Io,
  env: Record<string, string | undefined>,
): Promise<number> {
  const { range } = options;
  const cwd = process.cwd();
  const resolver = repoResolver();
  const repoOf = (dir: string): string => resolver.repoOf(dir).name;
  let prs: MergedPr[] | undefined;
  let ghFailure: string | undefined;
  try {
    prs = await mergedPullRequests(range, {
      cwd,
      env,
      ...(options.repo === undefined ? {} : { repo: options.repo }),
    });
  } catch (error) {
    if (!(error instanceof GhError) && !(error instanceof SyntaxError))
      throw error;
    ghFailure =
      error instanceof GhError ? error.message : 'gh returned invalid JSON';
  }
  const since = Date.parse(`${range.since}T00:00:00Z`);
  const listed = await transcriptFiles(
    options.projects ?? projectsDir(env),
    since,
  );
  const [scan, reviews] = await Promise.all([
    scanTokens(listed.files),
    scanReviewRuns(listed.files),
  ]);
  const events = scan.events.filter(
    (event) => event.day >= range.since && event.day <= range.until,
  );
  const ghRepo =
    options.repo === undefined
      ? repoOf(cwd)
      : (options.repo.split('/')[1] ?? '');
  const prOf = branchPrs(prs ?? []);
  const runsOf = (pr: MergedPr): number[] =>
    prOf.get(pr.branch) === pr.number
      ? reviews.runs
          .filter(
            (run) => run.branch === pr.branch && repoOf(run.cwd) === ghRepo,
          )
          .map((run) => run.time)
      : [];
  const lines = [
    `loopfactory metrics ${range.since} .. ${range.until}: ${listed.files.length - scan.skipped} transcripts read, ${listed.skipped + scan.skipped} skipped`,
    '',
    ...(prs === undefined
      ? [`PR numbers unavailable: ${ghFailure ?? 'gh failed'}`]
      : [
          ...reviewSection(prs, runsOf),
          '',
          ...defectSection(prs),
          '',
          ...recommendationSection(prs),
        ]),
    '',
    ...taskSection(events, repoOf, (repo, branch) =>
      repo === ghRepo ? prOf.get(branch) : undefined,
    ),
    '',
    ...cacheSection(events, repoOf),
  ];
  for (const line of lines) io.log(line);
  return prs === undefined ? 1 : 0;
}

export function parseMetricsArgs(
  args: readonly string[],
  now: Date,
): MetricsOptions | undefined {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? '';
    const value = args[index + 1];
    if (value === undefined || value.startsWith('--') || values.has(flag))
      return undefined;
    if (
      !['--days', '--since', '--until', '--repo', '--projects'].includes(flag)
    )
      return undefined;
    values.set(flag, value);
  }
  const range = rangeOf(values, now);
  const repo = values.get('--repo');
  if (range === undefined || (repo !== undefined && !GH_REPO.test(repo)))
    return undefined;
  const projects = values.get('--projects');
  return {
    range,
    ...(repo === undefined ? {} : { repo }),
    ...(projects === undefined ? {} : { projects }),
  };
}

function rangeOf(
  values: ReadonlyMap<string, string>,
  now: Date,
): DayRange | undefined {
  const days = values.get('--days');
  const since = values.get('--since');
  const untilValue = values.get('--until');
  if (days !== undefined && (since !== undefined || untilValue !== undefined))
    return undefined;
  if (untilValue !== undefined && since === undefined) return undefined;
  const today = dayOf(now.getTime());
  if (since !== undefined) {
    const until = untilValue ?? today;
    if (!isDay(since) || !isDay(until) || since > until) return undefined;
    return { since, until };
  }
  const count = days === undefined ? DEFAULT_DAYS : Number(days);
  if (!Number.isInteger(count) || count < 1 || count > MAX_DAYS)
    return undefined;
  return {
    since: dayOf(now.getTime() - (count - 1) * MS_PER_DAY),
    until: today,
  };
}

/** The merged PR of each head branch; the newest when a branch was reused. */
function branchPrs(prs: readonly MergedPr[]): Map<string, number> {
  const found = new Map<string, number>();
  for (const pr of prs)
    if (pr.branch !== '' && (found.get(pr.branch) ?? 0) < pr.number)
      found.set(pr.branch, pr.number);
  return found;
}

function isDay(value: string): boolean {
  return (
    DAY.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    dayOf(Date.parse(`${value}T00:00:00Z`)) === value
  );
}

function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

interface MetricsOptions {
  range: DayRange;
  repo?: string;
  projects?: string;
}
