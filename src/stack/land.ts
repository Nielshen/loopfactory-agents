/**
 * `loopfactory stack land`: the whole way of a finished branch in one call.
 *
 *   loopfactory stack land --title <title> --body <file> [--repo <owner/name>]
 *
 * From the branch's clean worktree it checks title and body, merges
 * `origin/main` in, runs `bun run check` in the `heavy` slot, pushes, opens
 * the pull request (never as a draft, whose skipped checks would stay on the
 * head) or gives the branch's open one that title and body, waits for the
 * host's checks and lands it with `stack merge`, which holds every rule of its
 * own, trust included. It merges the commit it checked and no other, and
 * refuses a draft or a pull request stacked on another branch. One line says
 * that it is merged; the first problem stops it and prints only that problem.
 * A run again picks up where it stopped.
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
import type { Host, PullRequest } from '../host/code-host.ts';
import { resolveHost } from '../host/resolve.ts';
import { acquireSlot, slotDir } from '../slot.ts';
import { stackMerge } from '../stack-merge.ts';
import type { MergeDeps } from '../stack-merge.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';
import { DEFAULT_MERGE_CHECK } from './merge-check.ts';
import { StackStop } from './merge-git.ts';
import { parseOpenBranchArgs } from './open.ts';
import { pushBranch } from './push.ts';

const USAGE =
  'usage: loopfactory stack land --title <title> --body <file> [--repo <owner/name>]';
const MAIN = 'main';
/** The end of a red command's output that the stop shows when no line says `FAIL`. */
const TAIL_LINES = 40;
const POLL_MS = 10_000;
/** How long the host's checks may take: 30 minutes. */
const CHECK_TRIES = 180;
/** How long nothing may run without the pull request being ready: 2 minutes. */
const IDLE_TRIES = 12;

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
    const { branch } = await finishedWork(cwd, env);
    const body = await rightBody(title, source, cwd);
    const host = await resolveHost({ cwd, env, repo });
    const open = await openPullRequest(host, branch);
    await mergeMain(branch, cwd, env);
    const { head } = await finishedWork(cwd, env);
    await checkHere(deps.mergeCheck ?? DEFAULT_MERGE_CHECK, cwd, env);
    const now = await finishedWork(cwd, env);
    if (now.head !== head || now.branch !== branch)
      throw new StackStop(`${branch} changed during the check; run again`);
    // Before the push, so that the checks it starts read the new text.
    if (open !== undefined && !(open.title === title && same(open.body, body)))
      await host.editPullRequest(open.number, { title, body });
    const refused = await pushBranch(host.name, branch, cwd, env);
    if (refused !== undefined) throw new StackStop(refused);
    const number =
      open?.number ??
      numberIn(
        await host.openPullRequest({
          head: branch,
          base: MAIN,
          title,
          body,
          isDraft: false,
        }),
      );
    await checksDone(host, number, head, deps.sleep ?? Bun.sleep);
    await quietly(async (quiet) =>
      stackMerge([String(number), ...repoArgs], quiet, cwd, env, {
        ...deps,
        onlyHead: head,
      }),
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

/** The checked-out branch and its commit, when all of its work is committed. */
async function finishedWork(
  cwd: string,
  env: Env,
): Promise<{ branch: string; head: string }> {
  const branch = await gitOk(['branch', '--show-current'], cwd, env);
  if (['', MAIN, 'master'].includes(branch))
    throw new StackStop(
      `${branch === '' ? 'a detached HEAD' : branch} is no branch to land`,
    );
  const dirty = await gitOk(['status', '--porcelain'], cwd, env);
  if (dirty !== '')
    throw new StackStop(`the worktree has uncommitted changes:\n${dirty}`);
  return { branch, head: await gitOk(['rev-parse', 'HEAD'], cwd, env) };
}

/** The branch's open pull request, unless `land` may not merge it. */
async function openPullRequest(
  host: Host,
  branch: string,
): Promise<Pick<PullRequest, 'number' | 'title' | 'body'> | undefined> {
  const all = await host.pullRequestsOf(branch, [
    'number',
    'state',
    'isCrossRepository',
    'baseRefName',
    'isDraft',
    'title',
    'body',
  ]);
  const open = all.find((pr) => pr.state === 'OPEN' && !pr.isCrossRepository);
  if (open !== undefined && open.baseRefName !== MAIN)
    throw new StackStop(
      `#${open.number} is stacked on ${open.baseRefName}, not on ${MAIN}; land a stack with stack merge`,
    );
  if (open?.isDraft === true)
    throw new StackStop(
      `#${open.number} is a draft; run stack ready ${open.number} when it is done`,
    );
  return open;
}

/** The body, when it and the title pass the rules of `check`. */
async function rightBody(
  title: string,
  source: string,
  cwd: string,
): Promise<string> {
  const body = await readFile(source, 'utf8').catch(() => undefined);
  if (body === undefined) throw new StackStop(`cannot read ${source}`);
  const { prBody } = await readHarnessConfig(cwd);
  const problems = [
    ...checkPrTitle(title).findings.map((finding) => finding.message),
    ...pullRequestBodyProblems(body, prBody, true),
  ];
  if (problems.length > 0) throw new StackStop(problems.join('\n'));
  return body;
}

async function mergeMain(branch: string, cwd: string, env: Env): Promise<void> {
  await gitOk(['fetch', '--quiet', 'origin', MAIN], cwd, env);
  const merged = await git(
    ['merge', '--quiet', '--no-edit', `origin/${MAIN}`],
    cwd,
    env,
  );
  if (merged.code === 0) {
    const changed = ['diff', '--name-only', `origin/${MAIN}`, 'HEAD'];
    if ((await gitOk(changed, cwd, env)) !== '') return;
    throw new StackStop(`nothing to land: ${MAIN} holds all of ${branch}`);
  }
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
      // `check` limits the output of each part itself.
      const first = output.findIndex((line) => line.startsWith('FAIL '));
      const shown = output.slice(first === -1 ? -TAIL_LINES : first);
      throw new StackStop([`${command.join(' ')} fails:`, ...shown].join('\n'));
    }
  } finally {
    await release?.();
  }
}

/**
 * Waits for the host's checks of `head`. For a moment after a push the host
 * shows the old head or no check, and after the last check it may still block:
 * only what stays so goes on to `stack merge`, which refuses it by name.
 */
async function checksDone(
  host: Host,
  number: number,
  head: string,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  let idle = 0;
  for (let tried = 0; tried < CHECK_TRIES; tried += 1) {
    const view = await host.pullRequest(number, [
      'state',
      'headRefOid',
      'checks',
      'checkCount',
      'mergeStateStatus',
    ]);
    if (view?.state !== 'OPEN') return;
    const isShown = view.headRefOid === head && view.checkCount > 0;
    if (isShown && view.checks === 'failure') return;
    const isRunning = isShown && view.checks === 'pending';
    const isBlocked = ['BLOCKED', 'UNKNOWN'].includes(view.mergeStateStatus);
    if (isShown && !isRunning && !isBlocked) return;
    idle = isRunning ? 0 : idle + 1;
    if (idle === IDLE_TRIES) return;
    await sleep(POLL_MS);
  }
  throw new StackStop(
    `the checks of #${number} have not finished; run again once they have`,
  );
}

function numberIn(url: string): number {
  const number = /\/(\d+)$/.exec(url)?.[1];
  if (number === undefined)
    throw new StackStop(`the host names no new pull request (${url})`);
  return Number(number);
}

/** Whether two bodies say the same; a host may drop the last line's end. */
function same(a: string, b: string): boolean {
  return a.trim() === b.trim();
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
