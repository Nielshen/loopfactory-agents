/**
 * `loopfactory handoff` (docs/plan/planning.md, section 8): the session's
 * loop state lives in the pull request description, between the handoff
 * markers, so a fresh session picks up from the PR.
 *
 *   loopfactory handoff [--pr <n>]              print the PR's handoff
 *   loopfactory handoff --write <file|-> [--pr <n>]   replace it
 *   loopfactory handoff --body [<file|->] [--pr <n>]  print the whole body, or replace it
 *   loopfactory handoff --plan [--task <T#>] [--slug <slug>]
 *   loopfactory handoff --stack [--pr <n>]      write the stack section
 *   loopfactory handoff --check [--pr <n>]      check the body, write nothing
 *   loopfactory handoff --init <file|->         write a new body's skeleton
 *   loopfactory handoff --line <path>:<n>       the handoff behind a line
 *
 * On Forgejo `FORGEJO_URL` names the server and `FORGEJO_TOKEN` the login
 * (docs/specs/forgejo.md). Every mode takes `--repo <owner/name>`. Without `--pr` the PR is the one of
 * the current branch.
 *
 * `--plan` prints the plan file `docs/specs/<slug>.plan.yaml`, or with
 * `--task` that task's entry, interface included; the slug and task default
 * to the stack branch's (`<type>/[<issue>-]<slug>-t<k>`). `--write` replaces
 * the handoff section through a file (`gh api -X PATCH … -F body=@<file>`) and refuses a
 * write that would break a marker or a heading, pass GitHub's length limit or
 * add a closing keyword that closes an issue the body does not mean to
 * close. `--stack` writes the whole stack (bottom to top, merged PRs kept,
 * stopping at another issue's PRs), its issue and plan file into every open
 * PR of the stack, under its Summary; it checks every PR before it writes
 * the first. `--check` runs the PR-body rules of `check` on the PR.
 * `--init` writes the skeleton of a new description (the `prBody.headings`
 * sections, then the handoff markers around `Friction: none`) to a file that does not exist yet, or
 * to stdout, for `loopfactory stack open --body`. `--body` with a file replaces
 * the whole description and refuses what `--write` refuses.
 * `--line` blames a line and prints the handoff of the PR that brought it.
 *
 * Exit codes: 0 done; 1 refused, or a problem found; 2 usage error.
 */
import { readFile, writeFile } from 'node:fs/promises';
import type { Io } from './check.ts';
import { exec } from './check/shared.ts';
import {
  bodySkeleton,
  bodyWarnings,
  handoffContent,
  lessonProblems,
  pullRequestBodyProblems,
  writeProblems,
} from './handoff/body-check.ts';
import type { BodyRules } from './handoff/body-check.ts';
import {
  BodyError,
  readSection,
  upsertSection,
  wrapSection,
} from './handoff/sections.ts';
import {
  issueOf,
  newClosingProblems,
  placeStack,
  renderStack,
} from './handoff/stack-section.ts';
import { stackOf, stackOrder } from './handoff/stack-walk.ts';
import { readHarnessConfig } from './harness-config.ts';
import { DESCRIPTION, HostError } from './host/code-host.ts';
import type { Description, DescriptionHost } from './host/code-host.ts';
import { codeHost } from './host/resolve.ts';
import { parsePlan, planPaths } from './plan.ts';
import type { PlanTask } from './plan.ts';
import { effectiveLint } from './toolchains/toolchain.ts';
import type { Env } from './worktree.ts';

const USAGE = [
  'usage: loopfactory handoff [--pr <n>] [--repo <owner/name>]',
  '       loopfactory handoff --write <file|-> | --stack | --check [--pr <n>] [--repo <owner/name>]',
  '       loopfactory handoff --body [<file|->] [--pr <n>] [--repo <owner/name>]',
  '       loopfactory handoff --init <file|->',
  '       loopfactory handoff --plan [--task <T#>] [--slug <slug>]',
  '       loopfactory handoff --line <path>:<n> [--repo <owner/name>]',
].join('\n');
const SECTION = 'handoff';
const HEADING = '## Handoff';
/** The attribution lines that close a body an agent wrote: a new handoff goes above them. */
const ATTRIBUTION = /^🤖 Generated with /m;
const EMPTY = 'No handoff section yet.';
const MODES = [
  'show',
  'write',
  'body',
  'init',
  'plan',
  'stack',
  'check',
  'line',
] as const;
const STACK_BRANCH =
  /^[a-z]+\/(?:\d+-)?(?<slug>[a-z0-9][a-z0-9-]*?)(?:-t(?<task>\d+))?$/;

export async function handoff(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const options = parseHandoffArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const context: Context = {
    io,
    cwd,
    env,
    host: codeHost({
      cwd,
      env,
      repo: options.repo,
      warn: (line) => {
        io.error(`handoff: warning: ${line}`);
      },
    }),
    rules: agentRules(
      (await readHarnessConfig(await repoRoot(cwd, env))).prBody,
      env,
    ),
  };
  try {
    return await runMode(options, context);
  } catch (error) {
    if (!(error instanceof BodyError || error instanceof HostError))
      throw error;
    io.error(`handoff: ${error.message}`);
    return 1;
  }
}

/** The PR-body rules of this run: an agent's run counts `Lesson:` lines at `error` (`effectiveLint`). */
function agentRules(rules: BodyRules, env: Env): BodyRules {
  return { ...rules, lessons: effectiveLint(rules.lessons ?? 'error', env) };
}

export function parseHandoffArgs(
  args: readonly string[],
): HandoffOptions | undefined {
  const options: Mutable<HandoffOptions> = { mode: 'show' };
  const modes: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = args[index + 1];
    if (arg === '--plan' || arg === '--stack' || arg === '--check') {
      modes.push(arg.slice(2));
      continue;
    }
    if (arg === '--body' && (value === undefined || value.startsWith('--'))) {
      modes.push('body');
      continue;
    }
    if (value === undefined || value === '') return undefined;
    if (arg === '--pr' && /^[1-9]\d*$/.test(value)) options.pr = Number(value);
    else if (arg === '--repo' && /^[\w.-]+\/[\w.-]+$/.test(value))
      options.repo = value;
    else if (
      (arg === '--write' || arg === '--init' || arg === '--body') &&
      (value === '-' || !value.startsWith('-'))
    ) {
      modes.push(arg.slice(2));
      options.source = value;
    } else if (arg === '--line') {
      const match = /^(.+):([1-9]\d*)$/.exec(value);
      if (match?.[1] === undefined) return undefined;
      modes.push('line');
      options.line = { path: match[1], line: Number(match[2]) };
    } else if (arg === '--task' && /^[Tt]\d+$/.test(value))
      options.task = `T${value.slice(1)}`;
    else if (arg === '--slug' && /^[a-z0-9][a-z0-9-]*$/.test(value))
      options.slug = value;
    else return undefined;
    index += 1;
  }
  if (modes.length > 1) return undefined;
  const mode = MODES.find((name) => name === (modes[0] ?? 'show'));
  if (mode === undefined) return undefined;
  options.mode = mode;
  const planOnly = options.task !== undefined || options.slug !== undefined;
  if (planOnly && options.mode !== 'plan') return undefined;
  if (options.mode === 'plan' && options.pr !== undefined) return undefined;
  if (options.mode === 'line' && options.pr !== undefined) return undefined;
  if (options.mode === 'init' && options.pr !== undefined) return undefined;
  return options;
}

async function runMode(
  options: HandoffOptions,
  context: Context,
): Promise<number> {
  if (options.mode === 'plan') return showPlan(options, context);
  if (options.mode === 'line' && options.line !== undefined)
    return showLine(options.line, context);
  if (options.mode === 'write' && options.source !== undefined)
    return write(options.source, options.pr, context);
  if (options.mode === 'body') return wholeBody(options, context);
  if (options.mode === 'init' && options.source !== undefined)
    return init(options.source, context);
  if (options.mode === 'stack') return writeStack(options.pr, context);
  if (options.mode === 'check') return check(options.pr, context);
  const pr = await prOf(options.pr, context);
  context.io.log(renderHandoff(pr));
  return 0;
}

async function showPlan(
  options: HandoffOptions,
  context: Context,
): Promise<number> {
  const root = await repoRoot(context.cwd, context.env);
  const fromBranch = branchPlan(await currentBranch(context));
  const slug = options.slug ?? fromBranch?.slug;
  const paths = slug === undefined ? undefined : planPaths(slug, root);
  if (paths === undefined)
    throw new Refusal(
      'not on a stack branch (<type>/[<issue>-]<slug>-t<k>); pass --slug <slug>',
    );
  const text = await readFile(paths.plan, 'utf8').catch(() => undefined);
  if (text === undefined)
    throw new Refusal(`no plan file ${paths.plan.slice(root.length + 1)}`);
  const parsed = parsePlan(text);
  if (parsed.tasks === undefined)
    throw new Refusal(`the plan does not parse: ${parsed.problems.join('; ')}`);
  const id =
    options.task ?? (options.slug === undefined ? fromBranch?.task : undefined);
  const tasks =
    id === undefined
      ? parsed.tasks
      : parsed.tasks.filter((task) => task.id === id);
  if (tasks.length === 0)
    throw new Refusal(
      `no task ${id ?? ''} in ${slug ?? ''}; tasks: ${parsed.tasks.map((task) => task.id).join(', ')}`,
    );
  context.io.log(
    [
      `Plan ${paths.plan.slice(root.length + 1)}:`,
      ...tasks.map(renderTask),
    ].join('\n\n'),
  );
  return 0;
}

/** One plan task as printed for a worker: every field, interface included. */
function renderTask(task: PlanTask): string {
  const list = (items: readonly string[]): string =>
    items.length === 0 ? 'none' : items.join(', ');
  return [
    `${task.id}: ${task.goal}`,
    `  interface: ${task.interface}`,
    `  files: ${list(task.files)}`,
    `  depends on: ${list(task.dependsOn)}`,
    `  covers: ${list(task.covers)}`,
  ].join('\n');
}

async function write(
  source: string,
  ref: number | undefined,
  context: Context,
): Promise<number> {
  const content = handoffContent(await textOf(source));
  if (content === undefined) throw new Refusal('the handoff text is empty');
  const pr = await writablePr(ref, context);
  const after = upsertSection(
    pr.body,
    SECTION,
    wrapSection(SECTION, `${HEADING}\n\n${content}`),
    { before: ATTRIBUTION },
  );
  await replaceBody(pr, after, context);
  return 0;
}

/** Prints the whole description, or replaces it with the text of `source`. */
async function wholeBody(
  { source, pr: ref }: HandoffOptions,
  context: Context,
): Promise<number> {
  if (source === undefined) {
    context.io.log((await prOf(ref, context)).body);
    return 0;
  }
  const after = await textOf(source);
  if (after.trim() === '') throw new Refusal('the body is empty');
  await replaceBody(await writablePr(ref, context), after, context);
  return 0;
}

async function textOf(source: string): Promise<string> {
  return source === '-' ? Bun.stdin.text() : readFile(source, 'utf8');
}

/** The PR to write to: without a number only an open one. */
async function writablePr(
  ref: number | undefined,
  context: Context,
): Promise<Description> {
  const pr = await prOf(ref, context);
  if (ref === undefined && pr.state !== 'OPEN')
    throw new Refusal(
      `PR #${pr.number} is ${pr.state}; pass --pr ${pr.number} to write to it`,
    );
  return pr;
}

/** Writes `after` as the body of `pr`, unless that would break something. */
async function replaceBody(
  pr: Description,
  after: string,
  context: Context,
): Promise<void> {
  const problems = [
    ...refusal(pr, pr.body, after, await closesIssues(pr, context.host)),
    ...(context.rules.lessons === 'warn'
      ? []
      : lessonProblems(after).map((problem) => `PR #${pr.number}: ${problem}`)),
  ];
  if (problems.length > 0) throw new Refusal(problems.join('\n'));
  warn(pr, after, context);
  await context.host.editPullRequest(pr.number, { body: after });
  context.io.log(`handoff: updated PR #${pr.number}`);
}

/** The skeleton of a new description, to a new file or to stdout. */
async function init(target: string, context: Context): Promise<number> {
  const skeleton = bodySkeleton(context.rules);
  if (target === '-') {
    context.io.log(skeleton.trimEnd());
    return 0;
  }
  try {
    await writeFile(target, skeleton, { flag: 'wx' });
  } catch (error) {
    if (isErrno(error, 'EEXIST'))
      throw new Refusal(`${target} already exists; pass a new file or -`);
    throw error;
  }
  context.io.log(
    `handoff: wrote ${target}; fill it, then loopfactory stack open --title <title> --body ${target}`,
  );
  return 0;
}

function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function writeStack(
  ref: number | undefined,
  context: Context,
): Promise<number> {
  const start = await prOf(ref, context);
  if (start.state !== 'OPEN')
    throw new Refusal(
      `PR #${start.number} is ${start.state}; only open PRs form a stack`,
    );
  const open = await stackOf(start, context.host, (line) =>
    context.io.error(line),
  );
  const stack = stackOrder(open);
  const root = await repoRoot(context.cwd, context.env);
  const edits: Edit[] = [];
  const top = open.at(-1)?.number;
  const issue = open
    .map((pr) => issueOf(pr.body))
    .find((found) => found !== undefined);
  for (const pr of open) {
    const plan = await planFileOf(pr.headRefName, root);
    const current = pr.body.replaceAll('\r\n', '\n');
    const after = placeStack(
      current,
      wrapSection(
        'stack',
        renderStack(stack, pr.number, { issue, plan, top: pr.number === top }),
      ),
    );
    if (after !== current)
      edits.push({ pr, before: current, after, closes: pr.number === top });
  }
  // Refuse before the first write, so a stack is never half written.
  const problems = edits.flatMap(({ pr, before, after, closes }) =>
    refusal(pr, before, after, closes),
  );
  if (problems.length > 0) throw new Refusal(problems.join('\n'));
  for (const { pr, after } of edits) {
    warn(pr, after, context);
    await context.host.editPullRequest(pr.number, { body: after });
    context.io.log(`handoff: stack updated in PR #${pr.number}`);
  }
  if (edits.length === 0)
    context.io.log('handoff: every stack section is current');
  return 0;
}

async function check(
  ref: number | undefined,
  context: Context,
): Promise<number> {
  const pr = await prOf(ref, context);
  warn(pr, pr.body, context);
  const problems = pullRequestBodyProblems(
    pr.body,
    context.rules,
    await closesIssues(pr, context.host),
  );
  if (problems.length > 0)
    throw new Refusal(
      problems.map((problem) => `PR #${pr.number}: ${problem}`).join('\n'),
    );
  context.io.log(`handoff: PR #${pr.number}: body ok`);
  return 0;
}

/** Whether `pr` may close issues: no open PR is stacked on its branch. */
async function closesIssues(
  pr: Description,
  host: DescriptionHost,
): Promise<boolean> {
  if (pr.headRefName === '') return true;
  const above = await host.pullRequestsOnto(pr.headRefName, DESCRIPTION);
  return above.length === 0;
}

async function showLine(ref: LineRef, context: Context): Promise<number> {
  const uncommitted = `line ${ref.line} is not committed yet`;
  const blame = await exec(
    [
      'git',
      'blame',
      '--porcelain',
      '-w',
      '-L',
      `${ref.line},${ref.line}`,
      '--',
      ref.path,
    ],
    { cwd: context.cwd, env: context.env },
  );
  if (blame.code !== 0) {
    if (/no such path .* in HEAD/.test(blame.stderr)) {
      context.io.log(uncommitted);
      return 0;
    }
    throw new Refusal(`git blame: ${blame.stderr.trim()}`);
  }
  const lines = blame.stdout.split('\n');
  const sha = /^([0-9a-f]{40,64}) /.exec(lines[0] ?? '')?.[1];
  if (sha === undefined) throw new Refusal('git blame returned no commit');
  if (/^0+$/.test(sha)) {
    context.io.log(uncommitted);
    return 0;
  }
  const subject =
    lines
      .find((line) => line.startsWith('summary '))
      ?.slice('summary '.length) ?? '';
  context.io.log(`Commit ${sha.slice(0, 7)} ${subject}`);
  let numbers = await context.host.pullRequestsForCommit(sha);
  const fromSubject = /\(#(\d+)\)\s*$/.exec(subject)?.[1];
  if (numbers.length === 0 && fromSubject !== undefined)
    numbers = [Number(fromSubject)];
  const prs: Description[] = [];
  for (const number of numbers) {
    const pr = await context.host.pullRequest(number, DESCRIPTION);
    if (pr) prs.push(pr);
  }
  if (prs.length === 0)
    context.io.log(`No PR found for commit ${sha.slice(0, 7)}.`);
  for (const pr of prs)
    context.io.log(
      [
        '',
        renderHandoff(pr),
        '',
        `Discussion: ${await context.host.discussion(pr)}`,
      ].join('\n'),
    );
  return 0;
}

/** The handoff of a PR as printed: its line, then the handoff text. */
function renderHandoff(pr: Description): string {
  return [prLine(pr), '', handoffContent(sectionOf(pr)) ?? EMPTY].join('\n');
}

/** What a write of `after` over `before` would break, one line each. */
function refusal(
  pr: Description,
  before: string,
  after: string,
  closes: boolean,
): string[] {
  return [
    ...writeProblems(before, after),
    ...newClosingProblems(before, after, closes),
  ].map((problem) => `PR #${pr.number}: ${problem}`);
}

function warn(pr: Description, body: string, context: Context): void {
  for (const warning of bodyWarnings(body, context.rules))
    context.io.error(`handoff: warning: PR #${pr.number}: ${warning}`);
}

async function prOf(
  ref: number | undefined,
  context: Context,
): Promise<Description> {
  if (ref !== undefined) {
    const pr = await context.host.pullRequest(ref, DESCRIPTION);
    if (!pr) throw new Refusal(`no PR #${ref}`);
    return pr;
  }
  const branch = await currentBranch(context);
  const pr =
    branch === ''
      ? undefined
      : await context.host.pullRequest(branch, DESCRIPTION);
  if (!pr)
    throw new Refusal(
      `no PR for ${branch === '' ? 'a detached HEAD' : branch}; open a draft PR first (loopfactory stack open)`,
    );
  return pr;
}

function sectionOf(pr: Description): string | undefined {
  try {
    return readSection(pr.body, SECTION);
  } catch (error) {
    throw new Refusal(
      `PR #${pr.number}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** The repo-relative plan file of a stack branch, when it exists. */
export async function planFileOf(
  branch: string,
  root: string,
): Promise<string | undefined> {
  const slug = branchPlan(branch)?.slug;
  const paths = slug === undefined ? undefined : planPaths(slug, root);
  if (paths === undefined || !(await Bun.file(paths.plan).exists()))
    return undefined;
  return paths.plan.slice(root.length + 1);
}

/** `<type>/[<issue>-]<slug>[-t<k>]` → the slug and the task, if any. */
export function branchPlan(
  branch: string,
): { slug: string; task: string | undefined } | undefined {
  const groups = STACK_BRANCH.exec(branch)?.groups;
  if (groups?.slug === undefined) return undefined;
  return {
    slug: groups.slug,
    task: groups.task === undefined ? undefined : `T${groups.task}`,
  };
}

async function currentBranch(context: Context): Promise<string> {
  const result = await exec(['git', 'branch', '--show-current'], {
    cwd: context.cwd,
    env: context.env,
  });
  return result.code === 0 ? result.stdout.trim() : '';
}

async function repoRoot(cwd: string, env: Env): Promise<string> {
  const result = await exec(['git', 'rev-parse', '--show-toplevel'], {
    cwd,
    env,
  });
  return result.code === 0 ? result.stdout.trim() : cwd;
}

function prLine(pr: Description): string {
  return `PR #${pr.number} ${pr.title} (${pr.state}) ${pr.url}`;
}

/** A refusal the user can act on: printed without a stack trace. */
class Refusal extends BodyError {}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export interface HandoffOptions {
  readonly mode: Mode;
  readonly pr?: number;
  readonly repo?: string;
  readonly source?: string;
  readonly line?: LineRef;
  readonly task?: string;
  readonly slug?: string;
}

type Mode = (typeof MODES)[number];

interface LineRef {
  readonly path: string;
  readonly line: number;
}

interface Context {
  readonly io: Io;
  readonly cwd: string;
  readonly env: Env;
  readonly host: DescriptionHost;
  readonly rules: BodyRules;
}

interface Edit {
  readonly pr: Description;
  readonly before: string;
  readonly after: string;
  readonly closes: boolean;
}
