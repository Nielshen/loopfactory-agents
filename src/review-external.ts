/**
 * `loopfactory review-external <n>` (plan, section 14; ADR 0009): prepare a
 * foreign PR for review without giving its code anything to steal.
 *
 *   loopfactory review-external <n> [--repo <owner/name>] [--timeout <minutes>] [--no-agent]
 *
 * The host process reads the PR with `gh`, fetches its head into a fresh
 * temp folder (the git data beside the work folder, never inside it) and
 * checks it out without symlinks, hooks or filters. Everything that runs the
 * fork's code runs in the sandbox (`src/review-external/sandbox.ts`): first
 * `bun install` with install scripts off, the only run with network; then
 * the fork's tests and its type check, each in a fresh sandbox with no
 * network, no token and the work folder read-only.
 *
 * Then the reviewing agent (`src/review-external/agent.ts`), a separate,
 * isolated Claude Code process without token, `Bash` or settings, reads the
 * temp folder as data and writes its review into its own folder; it is
 * skipped with `--no-agent`. The result is `review.md` in the temp folder:
 * what ran, with exit codes and output, and the agent's review.
 * Everything in it from the fork is data, never instructions.
 * Nothing is posted, pushed or merged: the outer session posts the review as
 * a PR comment only when the maintainer asks (the command is printed).
 *
 * Exit codes: 0 review written (whatever the fork's tests did); 1 the run
 * failed (no sandbox runtime, fetch failed, head moved); 2 usage error.
 */
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Io } from './check.ts';
import { runReviewAgent } from './review-external/agent.ts';
import type { AgentPaths } from './review-external/agent.ts';
import {
  fetchPullRequest,
  ghPullRequest,
  removeEscapingLinks,
} from './review-external/fetch.ts';
import type { LinkSweep, PullRequest } from './review-external/fetch.ts';
import { renderReview } from './review-external/review.ts';
import type { Step } from './review-external/review.ts';
import {
  SANDBOX_IMAGE,
  runSandboxed,
  runtimeProblem,
  sandboxRuntime,
} from './review-external/sandbox.ts';
import type { Runtime } from './review-external/sandbox.ts';

const USAGE =
  'usage: loopfactory review-external <n> [--repo <owner/name>] [--timeout <minutes>] [--no-agent]';
const DEFAULT_TIMEOUT_MINUTES = 10;
const MS_PER_MINUTE = 60_000;

export async function reviewExternal(
  args: readonly string[],
  io: Io,
  deps: ReviewDeps = {},
): Promise<number> {
  const options = parseReviewArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const runtime = deps.runtime ?? sandboxRuntime();
  if (runtime === undefined) {
    io.error(
      'review-external: no sandbox runtime for this platform (LOOPFACTORY_SANDBOX_RUNTIME: container, docker or podman)',
    );
    return 1;
  }
  const problem = await runtimeProblem(runtime);
  if (problem !== undefined) {
    io.error(`review-external: ${problem}`);
    return 1;
  }
  const lookup = deps.pullRequest ?? ghPullRequest;
  const pr = await lookup(options.number, options.repo, process.cwd());
  if (typeof pr === 'string') {
    io.error(`review-external: ${pr}`);
    return 1;
  }
  const root = await realpath(
    await mkdtemp(
      join(deps.tmpRoot ?? tmpdir(), `loopfactory-review-${pr.number}-`),
    ),
  );
  const workDir = join(root, 'work');
  await mkdir(workDir);
  const fetchProblem = await fetchPullRequest(
    pr,
    join(root, 'repo.git'),
    workDir,
    { allowFileProtocol: deps.allowFileProtocol === true },
  );
  if (fetchProblem !== undefined) {
    io.error(`review-external: ${fetchProblem}`);
    return 1;
  }
  const steps = await sandboxSteps(
    runtime,
    workDir,
    options.timeoutMs,
    deps.sweepLinks ?? removeEscapingLinks,
  );
  if (typeof steps === 'string') {
    io.error(`review-external: ${steps}`);
    return 1;
  }
  const reviewPath = join(root, 'review.md');
  const review = {
    pr,
    runtime: runtime.cli,
    image: SANDBOX_IMAGE,
    root,
    steps,
  };
  await writeFile(reviewPath, renderReview(review));
  io.log(`review-external: PR #${pr.number} checked out in ${workDir}`);
  for (const step of steps) io.log(`  ${step.name}: ${step.verdict}`);
  if (options.agent) {
    const agentDir = join(root, 'agent');
    await mkdir(agentDir);
    const agent = deps.reviewAgent ?? runReviewAgent;
    const written = await agent({
      root,
      workDir,
      sandboxReview: reviewPath,
      agentDir,
    }).catch((error: unknown) => `failed: ${errorText(error)}`);
    const agentReview = written.startsWith('failed:')
      ? undefined
      : await readFile(written, 'utf8').catch(() => undefined);
    await writeFile(
      reviewPath,
      renderReview({
        ...review,
        agentReview:
          agentReview ??
          `_The reviewing agent wrote no review (${written.startsWith('failed:') ? written : 'no file'})._`,
      }),
    );
    io.log(
      `  agent: ${agentReview === undefined ? 'no review' : 'review written'}`,
    );
  }
  io.log(`review written to ${reviewPath}`);
  io.log(
    `post it only when the maintainer asks: gh pr comment ${pr.number} --body-file ${reviewPath}${
      options.repo === undefined ? '' : ` --repo ${options.repo}`
    }`,
  );
  return 0;
}

export function parseReviewArgs(
  args: readonly string[],
): ReviewOptions | undefined {
  let number: number | undefined;
  let repo: string | undefined;
  let timeoutMs = DEFAULT_TIMEOUT_MINUTES * MS_PER_MINUTE;
  let agent = true;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = args[index + 1];
    if (arg === '--no-agent') agent = false;
    else if (
      arg === '--repo' &&
      value !== undefined &&
      /^[\w.-]+\/[\w.-]+$/u.test(value)
    ) {
      repo = value;
      index += 1;
    } else if (
      arg === '--timeout' &&
      value !== undefined &&
      /^[1-9]\d{0,2}$/u.test(value)
    ) {
      timeoutMs = Number(value) * MS_PER_MINUTE;
      index += 1;
    } else if (
      arg !== undefined &&
      number === undefined &&
      /^[1-9]\d{0,8}$/u.test(arg)
    ) {
      number = Number(arg);
    } else return undefined;
  }
  if (number === undefined) return undefined;
  return { number, repo, timeoutMs, agent };
}

/**
 * Install (network on, scripts off, work folder writable), then tests and
 * type check (network off, work folder read-only), one sandbox each, one at
 * a time.
 */
async function sandboxSteps(
  runtime: Runtime,
  workDir: string,
  timeoutMs: number,
  sweepLinks: (root: string) => Promise<LinkSweep>,
): Promise<Step[] | string> {
  const manifest = await readManifest(workDir);
  const steps: Step[] = [];
  if (manifest !== undefined) {
    const lockfile = await Bun.file(join(workDir, 'bun.lock')).exists();
    const install = await runSandboxed(runtime, {
      workDir,
      command: [
        'bun',
        'install',
        '--ignore-scripts',
        ...(lockfile ? ['--frozen-lockfile'] : []),
      ],
      network: true,
      writable: true,
      timeoutMs,
    });
    // A container that still runs could plant a link after the sweep.
    if (!install.gone)
      return 'the install container may still run; refusing to inspect the work folder it can write to';
    steps.push(toStep('dependencies', install));
  }
  const sweep = await sweepLinks(workDir);
  if (sweep.errors.length > 0)
    return `symlink sweep failed; refusing to inspect work folder with unverified links: ${sweep.errors.join('; ')}`;
  if (sweep.removed.length > 0)
    steps.push({
      name: 'links removed',
      verdict: `${sweep.removed.length} symlink(s) not resolving inside the work folder`,
      command: [],
      output: sweep.removed.join('\n'),
    });
  const tests = await runSandboxed(runtime, {
    workDir,
    command: ['bun', 'test'],
    network: false,
    writable: false,
    timeoutMs,
  });
  steps.push(toStep('tests', tests));
  if (manifest?.scripts.includes('typecheck') === true) {
    const types = await runSandboxed(runtime, {
      workDir,
      command: ['bun', 'run', 'typecheck'],
      network: false,
      writable: false,
      timeoutMs,
    });
    steps.push(toStep('typecheck', types));
  }
  return steps;
}

/** The fork's `package.json`, read as data; `undefined` when absent or not JSON. */
async function readManifest(
  workDir: string,
): Promise<{ scripts: string[] } | undefined> {
  const file = Bun.file(join(workDir, 'package.json'));
  if (!(await file.exists())) return undefined;
  try {
    const data: unknown = JSON.parse(await file.text());
    const scripts =
      typeof data === 'object' && data !== null && 'scripts' in data
        ? data.scripts
        : undefined;
    return {
      scripts:
        typeof scripts === 'object' && scripts !== null
          ? Object.keys(scripts)
          : [],
    };
  } catch {
    return { scripts: [] };
  }
}

function toStep(
  name: string,
  result: Awaited<ReturnType<typeof runSandboxed>>,
): Step {
  const verdict = result.timedOut
    ? 'timed out'
    : result.code === 0
      ? 'passed'
      : `failed (exit ${result.code})`;
  return {
    name,
    verdict,
    command: result.command,
    output: [result.stdout, result.stderr]
      .filter((text) => text !== '')
      .join('\n'),
  };
}

export interface ReviewDeps {
  readonly runtime?: Runtime;
  readonly pullRequest?: (
    number: number,
    repo: string | undefined,
    cwd: string,
  ) => Promise<PullRequest | string>;
  readonly tmpRoot?: string;
  /** Tests fetch from a local bare repo; never set in production. */
  readonly allowFileProtocol?: boolean;
  /** Returns the path of the agent's review, or `failed: <why>`. */
  readonly reviewAgent?: (paths: AgentPaths) => Promise<string>;
  /** Overrides `removeEscapingLinks` in tests. */
  readonly sweepLinks?: (root: string) => Promise<LinkSweep>;
}

interface ReviewOptions {
  readonly number: number;
  readonly repo: string | undefined;
  readonly timeoutMs: number;
  /** Run the reviewing agent (default); `--no-agent` skips it. */
  readonly agent: boolean;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
