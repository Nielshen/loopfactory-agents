/**
 * `loopfactory stack land`: the whole way of a finished branch in one call.
 *
 *   loopfactory stack land --title <title> --body <file> [--repo <owner/name>]
 *
 * From the branch's clean worktree it checks title and body, merges
 * `origin/main` in, runs `bun run check` in the `heavy` slot, pushes, opens
 * the pull request (or takes the branch's open one) and lands it with
 * `stack merge`, which waits for the host's checks and holds every rule of
 * its own, trust included. One line says that it is merged; the first problem
 * stops it and prints only that problem. A run again picks up where it
 * stopped.
 *
 * Exit codes: 0 merged; 1 stopped; 2 usage error.
 */
import { readFile } from 'node:fs/promises';
import type { Io } from '../check.ts';
import { checkPrTitle } from '../check/pr-title.ts';
import { childEnv, exec } from '../check/shared.ts';
import { pullRequestBodyProblems } from '../handoff/body-check.ts';
import { readHarnessConfig } from '../harness-config.ts';
import { HostError } from '../host/code-host.ts';
import type { Host } from '../host/code-host.ts';
import { resolveHost } from '../host/resolve.ts';
import { acquireSlot, slotDir } from '../slot.ts';
import { stackMerge } from '../stack-merge.ts';
import type { MergeDeps } from '../stack-merge.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';
import { DEFAULT_MERGE_CHECK } from './merge-check.ts';
import { StackStop } from './merge-git.ts';
import { markReady, openBranch, parseOpenBranchArgs } from './open.ts';
import { pushBranch } from './push.ts';

const USAGE =
  'usage: loopfactory stack land --title <title> --body <file> [--repo <owner/name>]';
const MAIN = 'main';
/** The end of a red check's output that the stop shows. */
const TAIL_LINES = 40;
/** How long the first check may take to appear: 12 polls of 10 s. */
const FIRST_CHECK_TRIES = 12;
const POLL_MS = 10_000;

export async function land(
  args: readonly string[],
  io: Io,
  cwd: string,
  env: Env,
  deps: MergeDeps = {},
): Promise<number> {
  const options = parseOpenBranchArgs(args);
  if (options?.base !== MAIN || options.source === '-') {
    io.error(USAGE);
    return 2;
  }
  const { title, source, repo } = options;
  const repoArgs = repo === undefined ? [] : ['--repo', repo];
  try {
    const branch = await finishedBranch(cwd, env);
    await textIsRight(title, source, cwd);
    await mergeMain(cwd, env);
    await checkHere(deps.mergeCheck ?? DEFAULT_MERGE_CHECK, cwd, env);
    const host = await resolveHost({ cwd, env, repo });
    // An open pull request gets the merge and the last commits too.
    const refused = await pushBranch(host.name, branch, cwd, env);
    if (refused !== undefined) throw new StackStop(refused);
    await quietly(async (quiet) => openBranch(args, quiet, cwd, env));
    const url = (await host.openUrlOf(branch)) ?? '';
    const number = /\/(\d+)$/.exec(url)?.[1];
    if (number === undefined)
      throw new StackStop(`no open pull request of ${branch}`);
    await quietly(async (quiet) =>
      markReady([number, ...repoArgs], quiet, cwd, env),
    );
    await firstCheck(host, Number(number), deps.sleep ?? Bun.sleep);
    await quietly(async (quiet) =>
      stackMerge([number, ...repoArgs], quiet, cwd, env, deps),
    );
    io.log(`stack land: #${number} merged: ${title}`);
    return 0;
  } catch (error) {
    if (!(error instanceof StackStop || error instanceof HostError))
      throw error;
    io.error(`stack land: ${error.message}`);
    return 1;
  }
}

/** The checked-out branch, when all of its work is committed. */
async function finishedBranch(cwd: string, env: Env): Promise<string> {
  const branch = await gitOk(['branch', '--show-current'], cwd, env);
  if (['', MAIN, 'master'].includes(branch))
    throw new StackStop(
      `${branch === '' ? 'a detached HEAD' : branch} is no branch to land`,
    );
  const dirty = await gitOk(['status', '--porcelain'], cwd, env);
  if (dirty !== '')
    throw new StackStop(`the worktree has uncommitted changes:\n${dirty}`);
  return branch;
}

/** Title and body by the rules of `check`, before anything is pushed. */
async function textIsRight(
  title: string,
  source: string,
  cwd: string,
): Promise<void> {
  const body = await readFile(source, 'utf8').catch(() => undefined);
  if (body === undefined) throw new StackStop(`cannot read ${source}`);
  const { prBody } = await readHarnessConfig(cwd);
  const problems = [
    ...checkPrTitle(title).findings.map((finding) => finding.message),
    ...pullRequestBodyProblems(body, prBody, true),
  ];
  if (problems.length > 0) throw new StackStop(problems.join('\n'));
}

async function mergeMain(cwd: string, env: Env): Promise<void> {
  await gitOk(['fetch', '--quiet', 'origin', MAIN], cwd, env);
  const merged = await git(
    ['merge', '--quiet', '--no-edit', `origin/${MAIN}`],
    cwd,
    env,
  );
  if (merged.code === 0) return;
  const files = await gitOk(
    ['diff', '--name-only', '--diff-filter=U'],
    cwd,
    env,
  );
  await git(['merge', '--abort'], cwd, env);
  throw new StackStop(
    files === ''
      ? `git merge origin/${MAIN}: ${(merged.stderr || merged.stdout).trim()}`
      : `conflicts with ${MAIN} (the merge is undone) in:\n${files}`,
  );
}

async function checkHere(
  commands: readonly (readonly string[])[],
  cwd: string,
  env: Env,
): Promise<void> {
  const release = await acquireSlot('heavy', {
    dir: slotDir(env),
    cwd,
    pid: process.pid,
    waitMs: Number.POSITIVE_INFINITY,
    testSlots: 1,
  });
  try {
    for (const command of commands) {
      const ran = await exec([...command], { cwd, env: childEnv(env) });
      if (ran.code === 0) continue;
      const output = `${ran.stdout}\n${ran.stderr}`.trim().split('\n');
      throw new StackStop(
        [`${command.join(' ')} fails:`, ...output.slice(-TAIL_LINES)].join(
          '\n',
        ),
      );
    }
  } finally {
    await release?.();
  }
}

/** The host lists the checks of a new push only after a moment; without one `stack merge` refuses. */
async function firstCheck(
  host: Host,
  number: number,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  for (let tried = 0; tried < FIRST_CHECK_TRIES; tried += 1) {
    const view = await host.pullRequest(number, ['checkCount']);
    if (view === undefined || view.checkCount > 0) return;
    await sleep(POLL_MS);
  }
}

/** Runs a verb without its progress; what it reports as an error stops. */
async function quietly(verb: (io: Io) => Promise<number>): Promise<void> {
  const errors: string[] = [];
  const code = await verb({
    log: () => undefined,
    error: (line) => errors.push(line),
  });
  if (code !== 0) throw new StackStop(errors.join('\n'));
}

async function gitOk(
  args: readonly string[],
  cwd: string,
  env: Env,
): Promise<string> {
  const ran = await git(args, cwd, env);
  if (ran.code !== 0)
    throw new StackStop(`git ${args.join(' ')}: ${ran.stderr.trim()}`);
  return ran.stdout.trim();
}
