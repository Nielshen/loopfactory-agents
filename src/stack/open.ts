/**
 * The two `stack` verbs for one pull request, without a plan:
 *
 *   loopfactory stack open --title <title> --body <file|-> [--base <branch>] [--repo <owner/name>]
 *   loopfactory stack ready <pr> [--repo <owner/name>]
 *
 * `open` pushes the checked-out branch and opens its draft PR against
 * `--base` (default `main`). The title must be a Conventional Commit header,
 * as the rule `pr-title` asks. An open PR of the branch is named instead of
 * opening a second one. `ready` takes the draft mark off a PR.
 *
 * Exit codes: 0 done; 1 refused; 2 usage error.
 */
import { readFile } from 'node:fs/promises';
import type { Io } from '../check.ts';
import { checkPrTitle } from '../check/pr-title.ts';
import { HostError } from '../host/code-host.ts';
import { resolveHost } from '../host/resolve.ts';
import { git, startOf } from '../worktree.ts';
import type { Env } from '../worktree.ts';
import { pushBranch } from './push.ts';

const OPEN_USAGE =
  'usage: loopfactory stack open --title <title> --body <file|-> [--base <branch>] [--repo <owner/name>]';
const READY_USAGE = 'usage: loopfactory stack ready <pr> [--repo <owner/name>]';
const MAIN = 'main';
const REPO = /^[\w.-]+\/[\w.-]+$/;

export async function openBranch(
  args: readonly string[],
  io: Io,
  cwd: string,
  env: Env,
): Promise<number> {
  const options = parseOpenBranchArgs(args);
  if (options === undefined) {
    io.error(OPEN_USAGE);
    return 2;
  }
  return refusing('stack open', io, async () => {
    const { title, source, base, repo } = options;
    const wrong = checkPrTitle(title).findings[0];
    if (wrong !== undefined) return wrong.message;
    const body = await textOf(source);
    if (body === undefined) return `cannot read ${source}`;
    if (body.trim() === '')
      return 'the body is empty; loopfactory handoff --init <file> writes a skeleton';
    const shown = await git(['branch', '--show-current'], cwd, env);
    const branch = shown.stdout.trim();
    if (['', MAIN, 'master', base].includes(branch))
      return `${branch === '' ? 'a detached HEAD' : branch} is no branch for a PR; switch to the one with the work`;
    const host = await resolveHost({ cwd, env, repo });
    const existing = await host.openUrlOf(branch);
    if (existing !== undefined) {
      io.log(`stack open: ${branch} already has ${existing}`);
      return undefined;
    }
    const start = await startOf(base, cwd, env);
    const range = `${start}..${branch}`;
    const ahead = await git(['rev-list', '--count', range], cwd, env);
    if (ahead.code !== 0) return ahead.stderr.trim();
    if (ahead.stdout.trim() === '0')
      return `${branch} has no commit that ${start} lacks`;
    const failed = await pushBranch(host.name, branch, cwd, env);
    if (failed !== undefined) return failed;
    const url = await host.openPullRequest({
      head: branch,
      base,
      title,
      body,
      isDraft: true,
    });
    io.log(`stack open: ${branch} → ${url} (draft, base ${base})`);
    return undefined;
  });
}

export async function markReady(
  args: readonly string[],
  io: Io,
  cwd: string,
  env: Env,
): Promise<number> {
  const [pr = '', flag, repo, ...extra] = args;
  const valid =
    flag === undefined || (flag === '--repo' && REPO.test(repo ?? ''));
  if (!/^#?[1-9]\d*$/.test(pr) || !valid || extra.length > 0) {
    io.error(READY_USAGE);
    return 2;
  }
  return refusing('stack ready', io, async () => {
    const number = Number(pr.replace('#', ''));
    await (await resolveHost({ cwd, env, repo })).markReady(number);
    io.log(`stack ready: #${number} is ready for review`);
    return undefined;
  });
}

/** Runs `verb`; what it returns, or its host's error, is a refusal. */
async function refusing(
  name: string,
  io: Io,
  verb: () => Promise<string | undefined>,
): Promise<number> {
  const refused = await verb().catch((error: unknown) => {
    if (error instanceof HostError) return error.message;
    throw error;
  });
  if (refused === undefined) return 0;
  io.error(`${name}: ${refused}`);
  return 1;
}

async function textOf(source: string): Promise<string | undefined> {
  if (source === '-') return Bun.stdin.text();
  return readFile(source, 'utf8').catch(() => undefined);
}

export function parseOpenBranchArgs(
  args: readonly string[],
): OpenBranchOptions | undefined {
  const given = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index] ?? '';
    const value = args[index + 1] ?? '';
    if (
      !['--title', '--body', '--base', '--repo'].includes(flag) ||
      given.has(flag) ||
      value === '' ||
      (value.startsWith('-') && !(flag === '--body' && value === '-'))
    )
      return undefined;
    given.set(flag, value);
  }
  const title = given.get('--title');
  const source = given.get('--body');
  const repo = given.get('--repo');
  if (title === undefined || source === undefined) return undefined;
  if (repo !== undefined && !REPO.test(repo)) return undefined;
  return { title, source, base: given.get('--base') ?? MAIN, repo };
}

interface OpenBranchOptions {
  readonly title: string;
  /** The body's file, or `-` for stdin. */
  readonly source: string;
  readonly base: string;
  readonly repo: string | undefined;
}
