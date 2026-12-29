/**
 * GitHub behind `CodeHost`, through `gh`. A body is always written through a
 * file (`gh api -X PATCH … -F body=@<file>`), never as an argument, so its
 * text never passes through a shell or a process list. The REST call skips
 * the GraphQL lookups of `gh pr edit`, which can hang; every call has a time
 * limit (`exec`). `gh-arguments.test.ts` pins the arguments of every call.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TIMED_OUT, exec, isRecord } from '../check/shared.ts';
import type { ExecResult } from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type {
  Field,
  GithubHost,
  NewPullRequest,
  PullRequest,
} from './code-host.ts';
import { parsePullRequest } from './pull-request.ts';

/** What `gh` says when there is no such pull request. */
const NO_PR =
  /no (?:open )?pull requests? found|could not resolve to a pullrequest/i;
const REPO = 'repos/{owner}/{repo}';
/** The fields `gh` has under another name. */
const JSON_NAMES: Partial<Record<Field, string>> = {
  checks: 'statusCheckRollup',
  checkCount: 'statusCheckRollup',
};
/** Far more than a branch has; `gh` lists 30 by default. */
const MAX_LISTED = 1000;
const STATES = new Set(['OPEN', 'MERGED', 'CLOSED']);
/** The fields `gh` always answers with text when asked. */
const TEXT_FIELDS: ReadonlySet<Field> = new Set<Field>([
  'url',
  'state',
  'title',
  'body',
  'baseRefName',
  'headRefName',
  'headRefOid',
]);

/** The repo of `cwd` on GitHub, or the one `repo` (`owner/name`) names. */
export function githubHost(
  where: Gh & { readonly repo?: string | undefined },
): GithubHost {
  const { cwd, env, repo } = where;
  // `gh api` honours GH_REPO too; the calls of `stack open` name it themselves.
  const gh: Gh = {
    cwd,
    env: repo === undefined ? env : { ...env, GH_REPO: repo },
  };
  const repoArgs = repo === undefined ? [] : ['--repo', repo];
  return {
    name: 'GitHub',
    pullRequest: async (ref, fields) => viewed(gh, ref, fields),
    currentTitle: async () => {
      const args = ['pr', 'view', '--json', 'title', '--jq', '.title'];
      const result = await runGh(gh, args);
      const title = result.stdout.trim();
      return result.code === 0 && title !== '' ? title : undefined;
    },
    openUrlOf: async (branch) => {
      const out = await runOk(gh, [
        'pr',
        'list',
        '--head',
        branch,
        '--state',
        'open',
        '--json',
        'url',
        '--jq',
        '.[0].url // ""',
        ...repoArgs,
      ]);
      return lastLine(out) || undefined;
    },
    pullRequestsOf: async (branch, fields) =>
      listed(gh, ['--head', branch, '--state', 'all'], fields),
    pullRequestsOnto: async (branch, fields) =>
      listed(gh, ['--base', branch, '--state', 'open'], fields),
    pullRequestsForCommit: async (sha) => forCommit(gh, sha),
    openPullRequest: async (pr) =>
      lastLine(await runOk(gh, [...createArgs(pr), ...repoArgs])),
    markReady: async (number) => {
      await runOk(gh, ['pr', 'ready', String(number)]);
    },
    editPullRequest: async (number, change) => {
      if ('body' in change) await writeText(gh, number, change);
      else
        await runOk(gh, ['pr', 'edit', String(number), '--base', change.base]);
    },
    mergePullRequest: async (number, head, timeoutMs) => {
      const merged = await runGh(
        gh,
        [
          'pr',
          'merge',
          String(number),
          '--squash',
          '--match-head-commit',
          head,
        ],
        timeoutMs,
      );
      if (merged.code === TIMED_OUT) return 'timed out';
      if (merged.code !== 0)
        throw new HostError(`gh pr merge ${number}`, detailOf(merged));
      return 'accepted';
    },
    deleteBranch: async (branch) => {
      const ref = branch.split('/').map(encodeURIComponent).join('/');
      const path = `${REPO}/git/refs/heads/${ref}`;
      await runOk(gh, ['api', '-X', 'DELETE', path, '--silent']);
    },
    defaultBranch: async () => defaultBranch(gh),
    discussion: async (pr) =>
      Promise.resolve(`gh pr view ${pr.number} --comments`),
  };
}

async function viewed<F extends Field>(
  gh: Gh,
  ref: number | string | undefined,
  fields: readonly F[],
): Promise<Pick<PullRequest, F> | undefined> {
  const view = ['pr', 'view', ...(ref === undefined ? [] : [String(ref)])];
  const command = `gh ${view.join(' ')}`;
  const result = await runGh(gh, [...view, '--json', jsonNames(fields)]);
  if (result.code === 0)
    return answered(command, JSON.parse(result.stdout), fields);
  if (NO_PR.test(result.stderr)) return undefined;
  throw new HostError(command, detailOf(result));
}

async function listed<F extends Field>(
  gh: Gh,
  filter: readonly string[],
  fields: readonly F[],
): Promise<Pick<PullRequest, F>[]> {
  const limit = ['--limit', String(MAX_LISTED)];
  const json = ['--json', jsonNames(fields)];
  const parsed: unknown = JSON.parse(
    await runOk(gh, ['pr', 'list', ...filter, ...limit, ...json]),
  );
  if (!Array.isArray(parsed))
    throw new HostError('gh pr list', 'returned an invalid PR list');
  if (parsed.length >= MAX_LISTED)
    throw new HostError(
      'gh pr list',
      `${filter.join(' ')} gives ${MAX_LISTED} PRs or more; the list may be cut off`,
    );
  return parsed.map((entry: unknown) => answered('gh pr list', entry, fields));
}

function jsonNames(fields: readonly Field[]): string {
  return [...new Set(fields.map((name) => JSON_NAMES[name] ?? name))].join(',');
}

/** The PR of an answer that holds every field asked for. */
function answered(
  command: string,
  value: unknown,
  fields: readonly Field[],
): PullRequest {
  const pr = parsePullRequest(value);
  const missing = fields.find(
    (name) =>
      TEXT_FIELDS.has(name) &&
      !(isRecord(value) && typeof value[name] === 'string'),
  );
  if (
    pr === undefined ||
    missing !== undefined ||
    (fields.includes('state') && !STATES.has(pr.state))
  )
    throw new HostError(
      command,
      `returned an invalid PR (${missing ?? (pr === undefined ? 'number' : 'state')})`,
    );
  return pr;
}

async function forCommit(gh: Gh, sha: string): Promise<number[]> {
  const path = `${REPO}/commits/${sha}/pulls`;
  const result = await runGh(gh, ['api', path, '--jq', '.[].number']);
  if (result.code !== 0) {
    if (/422|No commit found/.test(result.stderr)) return [];
    throw new HostError('gh api', detailOf(result));
  }
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line))
    .map(Number);
}

function createArgs(pr: NewPullRequest): string[] {
  return [
    'pr',
    'create',
    ...(pr.isDraft ? ['--draft'] : []),
    '--base',
    pr.base,
    '--head',
    pr.head,
    '--title',
    pr.title,
    '--body',
    pr.body,
  ];
}

/** Writes the body, through a temp file, and a title to PR `number`. */
async function writeText(
  gh: Gh,
  number: number,
  { body, title }: { readonly body: string; readonly title?: string },
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-pr-body-'));
  try {
    const file = join(dir, 'body.md');
    await writeFile(file, body);
    await runOk(gh, [
      'api',
      '-X',
      'PATCH',
      `${REPO}/pulls/${number}`,
      '-F',
      `body=@${file}`,
      ...(title === undefined ? [] : ['-f', `title=${title}`]),
      '--silent',
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function defaultBranch(gh: Gh): Promise<string> {
  const result = await runGh(gh, ['api', REPO]);
  const parsed: unknown =
    result.code === 0 ? JSON.parse(result.stdout) : undefined;
  if (!isRecord(parsed) || typeof parsed.default_branch !== 'string')
    throw new HostError(
      `gh api ${REPO}`,
      `no default branch (${result.stderr.trim()})`,
    );
  return parsed.default_branch;
}

async function runOk(gh: Gh, args: readonly string[]): Promise<string> {
  const result = await runGh(gh, args);
  if (result.code !== 0)
    throw new HostError(`gh ${args.slice(0, 2).join(' ')}`, detailOf(result));
  return result.stdout;
}

/** Runs `gh`; `timeoutMs` replaces the default limit of every `gh` call. */
export async function runGh(
  gh: Gh,
  args: readonly string[],
  timeoutMs?: number,
): Promise<ExecResult> {
  return exec(['gh', ...args], {
    cwd: gh.cwd,
    env: gh.env,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function detailOf(result: ExecResult): string {
  return (result.stderr || result.stdout).trim() || `gh exited ${result.code}`;
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1)?.trim() ?? '';
}

/** Where `gh` runs: its working directory and environment. */
export interface Gh {
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
}
