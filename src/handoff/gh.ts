/**
 * The `gh` calls around pull request descriptions. A body is always written
 * through a file (`gh api -X PATCH … -F body=@<file>`), never as an
 * argument, so its text never passes through a shell or a process list. The
 * REST call skips the GraphQL lookups of `gh pr edit`, which can hang; every
 * call has a time limit (`exec`).
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec, isRecord } from '../check/shared.ts';
import { BodyError } from './sections.ts';

/** What `gh` says when there is no such pull request. */
export const NO_PR =
  /no (?:open )?pull requests? found|could not resolve to a pullrequest/i;

const PR_FIELDS = 'number,url,state,body,title,baseRefName,headRefName';

/** The PR of a number or branch name; undefined when there is none. */
export async function pullRequest(
  ref: string,
  gh: Gh,
): Promise<PullRequest | undefined> {
  const result = await run(gh, ['pr', 'view', ref, '--json', PR_FIELDS]);
  if (result.code !== 0) {
    if (NO_PR.test(result.stderr)) return undefined;
    throw new BodyError(`gh pr view ${ref}: ${result.stderr.trim()}`);
  }
  return toPullRequest(JSON.parse(result.stdout));
}

/**
 * Deletes `branch` on GitHub unless open PRs are stacked on it, and returns
 * those PRs; empty means it is deleted. GitHub closes every open PR whose
 * base branch is deleted, and a closed PR cannot be reopened onto a branch
 * that is gone (docs/lessons/2026-12-18-deleted-base-closes-stack.md).
 */
export async function deleteBranchUnlessStacked(
  branch: string,
  gh: Gh,
): Promise<PullRequest[]> {
  const stacked = await openPullRequestsOnto(branch, gh);
  if (stacked.length > 0) return stacked;
  const ref = branch.split('/').map(encodeURIComponent).join('/');
  await runOk(gh, [
    'api',
    '-X',
    'DELETE',
    `repos/{owner}/{repo}/git/refs/heads/${ref}`,
    '--silent',
  ]);
  return [];
}

/** Open PRs whose base is `branch`: the PRs stacked on it. */
export async function openPullRequestsOnto(
  branch: string,
  gh: Gh,
): Promise<PullRequest[]> {
  const out = await runOk(gh, [
    'pr',
    'list',
    '--base',
    branch,
    '--state',
    'open',
    '--json',
    PR_FIELDS,
  ]);
  const parsed: unknown = JSON.parse(out);
  if (!Array.isArray(parsed))
    throw new BodyError('gh returned an invalid PR list');
  return parsed.map(toPullRequest);
}

/** Writes `body` to PR `number` through a temp file. */
export async function editBody(
  number: number,
  body: string,
  gh: Gh,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-pr-body-'));
  try {
    const file = join(dir, 'body.md');
    await writeFile(file, body);
    await runOk(gh, [
      'api',
      '-X',
      'PATCH',
      `repos/{owner}/{repo}/pulls/${number}`,
      '-F',
      `body=@${file}`,
      '--silent',
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The PRs GitHub knows for a commit; empty for a local-only commit. */
export async function pullRequestsForCommit(
  sha: string,
  gh: Gh,
): Promise<number[]> {
  const result = await run(gh, [
    'api',
    `repos/{owner}/{repo}/commits/${sha}/pulls`,
    '--jq',
    '.[].number',
  ]);
  if (result.code !== 0) {
    if (/422|No commit found/.test(result.stderr)) return [];
    throw new BodyError(`gh api: ${result.stderr.trim()}`);
  }
  return result.stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line))
    .map(Number);
}

async function runOk(gh: Gh, args: readonly string[]): Promise<string> {
  const result = await run(gh, args);
  if (result.code !== 0)
    throw new BodyError(
      `gh ${args.slice(0, 2).join(' ')}: ${(result.stderr || result.stdout).trim()}`,
    );
  return result.stdout;
}

/** Runs `gh`; `timeoutMs` replaces the default limit of every `gh` call. */
export function run(
  gh: Gh,
  args: readonly string[],
  timeoutMs?: number,
): ReturnType<typeof exec> {
  return exec(['gh', ...args], {
    cwd: gh.cwd,
    env: gh.env,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function toPullRequest(parsed: unknown): PullRequest {
  if (!isRecord(parsed) || typeof parsed.number !== 'number')
    throw new BodyError('gh returned an invalid PR');
  const text = (key: string): string => {
    const value = parsed[key];
    return typeof value === 'string' ? value : '';
  };
  return {
    number: parsed.number,
    url: text('url'),
    state: text('state'),
    body: text('body'),
    title: text('title'),
    baseRefName: text('baseRefName'),
    headRefName: text('headRefName'),
  };
}

/**
 * Where `gh` runs: its working directory and environment. Another repo than
 * the one of `cwd` is named by `GH_REPO`, which `gh api` honours too.
 */
export interface Gh {
  readonly cwd: string;
  readonly env: Record<string, string | undefined>;
}

export interface PullRequest {
  readonly number: number;
  readonly url: string;
  /** `OPEN`, `MERGED` or `CLOSED`. */
  readonly state: string;
  readonly body: string;
  readonly title: string;
  readonly baseRefName: string;
  readonly headRefName: string;
}
