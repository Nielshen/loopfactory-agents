import { parseAcceptanceSection } from './acceptance/config.ts';
import { codeKey } from './acceptance/kept.ts';
import { UsageError, runAcceptance, suiteLine } from './acceptance/run.ts';
import type { RunReport, TestResult } from './acceptance/run.ts';
import { SetupFailure } from './acceptance/suite.ts';
/**
 * `loopfactory acceptance`: runs the product's acceptance suites
 * (`acceptance/<slug>.spec.ts`, src/acceptance/suite.ts) against the app
 * through the project's adapter (src/acceptance/adapter.ts).
 *
 *   loopfactory acceptance [slug ...] [--only <n>[,<m>]] [--slow] [--rebuild]
 *                          [--record [--review [--pr <n>]]]
 *
 * Every suite or the named ones, in file and array order. `--only 3` runs
 * only those sentences of the one suite named. `--record` films each suite
 * into `<outDir>/<slug>.webm` with a chapter per sentence; `--review` drafts
 * a round of the local review app per clip (`loopfactory review`), which asks
 * whether the clip shows the sentences. The end is a Markdown block for the
 * PR's `## Acceptance` section. Suites are frozen once on `main`: `check`
 * names every changed one (src/check/frozen.ts) and the code owner reviews it.
 *
 * Exit codes: 0 no test failed (pending and skipped do not fail); 1 a test
 * failed; 2 usage error, a suite that does not load, or an app or browser
 * that cannot start.
 */
import type { Io } from './check.ts';
import { exec } from './check/shared.ts';
import { configSection } from './harness-config.ts';
import { issueSettings } from './issues/drafts.ts';
import { gitIn, repoTop } from './quality/git.ts';
import { draftReview } from './review/acceptance-round.ts';
import type { Review } from './review/acceptance-round.ts';
import { loadReviewConfig } from './review/config.ts';
import type { Env } from './worktree.ts';

const USAGE =
  'usage: loopfactory acceptance [slug ...] [--only <n>[,<m>]] [--slow] [--rebuild] [--record [--review [--pr <n>]]]';
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const SENTENCES = /^[1-9]\d*(?:,[1-9]\d*)*$/;

export async function acceptanceCommand(
  argv: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  try {
    return await acceptanceRun(argv, io, cwd, env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.error(`acceptance: ${message}`);
    return error instanceof UsageError || error instanceof SetupFailure ? 2 : 1;
  }
}

async function acceptanceRun(
  argv: readonly string[],
  io: Io,
  cwd: string,
  env: Env,
): Promise<number> {
  const args = parseAcceptanceArgs(argv);
  const git = gitIn(cwd, env);
  const root = await repoTop(git).catch(() => {
    throw new UsageError(`${cwd} is not in a git repo`);
  });
  const config = parseAcceptanceSection(
    await configSection(root, 'acceptance'),
  );
  const issuesDir = issueSettings(await configSection(root, 'issues')).dir;
  // Before the run: a bad review config stops it before any browser opens.
  const reviewConfig = args.review
    ? await loadReviewConfig(cwd, env)
    : undefined;
  const report = await runAcceptance({
    root,
    config,
    issuesDir,
    slugs: args.slugs,
    record: args.record,
    slow: args.slow,
    rebuild: args.rebuild,
    ...(args.only === undefined ? {} : { only: args.only }),
    code: () => codeKey(root, config.keyPaths, env, config.outDir),
    log: io.log,
    onResult: (result) => {
      io.log(`${result.slug} › ${result.title}: ${resultLine(result)}`);
    },
    onSuite: (times) => {
      io.log(suiteLine(times));
    },
  });
  if (report.results.length === 0) io.log('No acceptance tests found.');
  const blocks =
    reviewConfig === undefined
      ? plainBlocks(report, io)
      : await reviewBlocks(report, reviewConfig, args.pr, root, env, io);
  io.log(`\n${blocks.join('\n\n')}`);
  return report.results.some((result) => result.status === 'failed') ? 1 : 0;
}

export function parseAcceptanceArgs(argv: readonly string[]): AcceptanceArgs {
  const args: {
    slugs: string[];
    slow: boolean;
    record: boolean;
    review: boolean;
    rebuild: boolean;
    pr?: number;
    only?: number[];
  } = { slugs: [], slow: false, record: false, review: false, rebuild: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? '';
    if (arg === '--record') args.record = true;
    else if (arg === '--slow') args.slow = true;
    else if (arg === '--review') args.review = true;
    else if (arg === '--rebuild') args.rebuild = true;
    else if (arg === '--pr') {
      index += 1;
      const value = argv[index] ?? '';
      if (!/^[1-9]\d*$/.test(value))
        throw new UsageError('--pr needs a pull request number');
      args.pr = Number(value);
    } else if (arg === '--only') {
      index += 1;
      const value = argv[index] ?? '';
      if (!SENTENCES.test(value))
        throw new UsageError(
          '--only needs sentence numbers, such as --only 3 or --only 1,3',
        );
      args.only = [...new Set(value.split(',').map(Number))];
    } else if (arg.startsWith('-'))
      throw new UsageError(`unknown option ${arg}\n${USAGE}`);
    else if (SLUG.test(arg)) args.slugs.push(arg);
    else throw new UsageError(`not a suite slug: ${arg}`);
  }
  if (args.review && !args.record)
    throw new UsageError('--review needs --record');
  if (args.pr !== undefined && !args.review)
    throw new UsageError('--pr needs --review');
  return args;
}

function plainBlocks(report: RunReport, io: Io): string[] {
  for (const [slug, file] of report.videos) io.log(`${slug}: ${file}`);
  return [acceptanceMarkdown(report.results)];
}

/** A review round per recorded suite, and the Markdown that links each. */
async function reviewBlocks(
  report: RunReport,
  config: Awaited<ReturnType<typeof loadReviewConfig>>,
  pr: number | undefined,
  root: string,
  env: Env,
  io: Io,
): Promise<string[]> {
  if (report.videos.size === 0) {
    io.log('No recorded suite; nothing to review.');
    return [acceptanceMarkdown(report.results)];
  }
  const git = gitIn(root, env);
  const sha = (await git.run(['rev-parse', 'HEAD'])).trim();
  const number = pr ?? (await currentPr(root, env));
  const blocks: string[] = [];
  for (const [slug, file] of report.videos) {
    const own = report.results.filter((result) => result.slug === slug);
    const review = await draftReview(config, {
      file,
      slug,
      pr: number,
      sha,
      sentences: own,
    });
    io.log(`${slug}: ${review.url} (${review.clip})`);
    blocks.push(acceptanceMarkdown(own, review, sha));
  }
  io.log(
    `Watch with \`loopfactory review\` (http://127.0.0.1:${String(config.port)}/).`,
  );
  const rest = report.results.filter(
    (result) => !report.videos.has(result.slug),
  );
  if (rest.length > 0) blocks.push(acceptanceMarkdown(rest));
  return blocks;
}

/** The PR's `## Acceptance` block: each sentence with its result, the review round and commit. */
export function acceptanceMarkdown(
  results: readonly TestResult[],
  review?: Pick<Review, 'id' | 'url'>,
  sha?: string,
): string {
  const lines: string[] = [];
  const slugs = [...new Set(results.map((result) => result.slug))];
  if (slugs.length === 0) lines.push('No acceptance tests ran.');
  for (const slug of slugs) {
    if (lines.length > 0) lines.push('');
    lines.push(`\`acceptance/${slug}.spec.ts\`:`, '');
    for (const result of results.filter((entry) => entry.slug === slug))
      lines.push(`- ${result.title} — ${resultLine(result)}`);
  }
  const commit = sha === undefined ? '' : `commit \`${sha.slice(0, 7)}\``;
  if (review !== undefined)
    lines.push(
      '',
      `Video: review round \`${review.id}\`, ${review.url}${commit === '' ? '' : ` (${commit})`}; the clip lies on the reviewer's machine.`,
    );
  else if (commit !== '') lines.push('', `Recorded on ${commit}.`);
  return lines.join('\n');
}

async function currentPr(root: string, env: Env): Promise<number | undefined> {
  const view = await exec(
    ['gh', 'pr', 'view', '--json', 'number', '--jq', '.number'],
    { cwd: root, env },
  );
  const number = Number(view.stdout.trim());
  return view.code === 0 && Number.isInteger(number) && number > 0
    ? number
    : undefined;
}

function resultLine(result: TestResult): string {
  return result.status === 'passed' || result.message === undefined
    ? result.status
    : `${result.status}: ${result.message.split('\n')[0] ?? ''}`;
}

export interface AcceptanceArgs {
  readonly slugs: readonly string[];
  readonly slow: boolean;
  readonly record: boolean;
  /** Drafts a review round per recorded clip. */
  readonly review: boolean;
  readonly rebuild: boolean;
  readonly pr?: number;
  /** The sentence numbers to run. */
  readonly only?: readonly number[];
}
