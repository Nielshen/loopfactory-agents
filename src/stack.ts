/**
 * `loopfactory stack` (docs/plan/planning.md, section 8): one branch, one
 * pinned worktree and one draft PR per plan task.
 *
 *   loopfactory stack init <slug | plan.yaml> [--issue <n>] [--type <type>] [--base <branch>]
 *   loopfactory stack open <slug> <T#> [--repo <owner/name>]
 *   loopfactory stack open --title <title> --body <file|-> [--base <branch>] [--repo <owner/name>]
 *   loopfactory stack ready <pr> [--repo <owner/name>]
 *   loopfactory stack delete-branch <branch> [--repo <owner/name>]
 *
 * `init` runs `plan check` first and then reserves everything up front, in
 * wave order: per task the branch `<type>/[<issue>-]<slug>-t<k>` and its
 * pinned worktree `<repo>.worktrees/<slug>-t<k>` (`src/worktree.ts`). A task
 * without dependencies branches from `--base` (default `main`, taken from
 * `origin/main` when known) and becomes a sibling PR against it; a dependent
 * task branches from the task it depends on and becomes a PR stacked on that
 * branch. A task that depends on several tasks stacks on the one that itself
 * depends on all the others; when there is none, its PR would need two bases
 * and `init` refuses before it creates anything. A branch or worktree that
 * exists already, or a branch name that collides with an existing one
 * (`feat/x` against `feat/x/y`), is refused up front; when git still fails
 * half way, the branches and worktrees made so far are removed again. The
 * stack is recorded in the repo's git folder
 * (`loopfactory/stacks/<slug>.json`), never in the tree.
 *
 * `open` opens the task's draft PR at its first commit: it pushes the branch
 * and opens a draft PR with the recorded base and a title and
 * body generated from the plan entry; an open PR of the branch is recorded
 * instead of opening a second one. A stacked task opens only after the task
 * below it. Nothing is merged. With `--title` it does the same for the
 * checked-out branch, without a plan, and `ready` takes the draft mark off
 * (`src/stack/open.ts`).
 *
 * `delete-branch` deletes a branch on the server only while no open PR is stacked
 * on it (`src/stack/delete-branch.ts`).
 *
 * Exit codes: 0 done; 1 the plan, git or the host refused; 2 usage error.
 */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { Io } from './check.ts';
import { isRecord } from './check/shared.ts';
import { HostError } from './host/code-host.ts';
import { resolveHost } from './host/resolve.ts';
import {
  DEFAULT_CAP,
  SLUG,
  TASK_ID,
  checkPlanFiles,
  dependsOn,
  planPaths,
  slugOf,
  waves,
} from './plan.ts';
import type { PlanTask } from './plan.ts';
import { deleteBranch } from './stack/delete-branch.ts';
import { land } from './stack/land.ts';
import { markReady, openBranch } from './stack/open.ts';
import { pushBranch } from './stack/push.ts';
import {
  addWorktree,
  git,
  mainCheckout,
  startOf,
  worktreePath,
} from './worktree.ts';
import type { Env } from './worktree.ts';

const USAGE = [
  'usage: loopfactory stack init <slug | plan.yaml> [--issue <n>] [--type <type>] [--base <branch>]',
  '       loopfactory stack open <slug> <T#> [--repo <owner/name>]',
  '       loopfactory stack open --title <title> --body <file|-> [--base <branch>] [--repo <owner/name>]',
  '       loopfactory stack ready <pr> [--repo <owner/name>]',
  '       loopfactory stack land --title <title> --body <file> [--repo <owner/name>]',
  '       loopfactory stack delete-branch <branch> [--repo <owner/name>]',
].join('\n');
const TYPES = new Set(['feat', 'fix', 'refactor', 'perf', 'docs', 'test']);
const MAX_TITLE = 100;
const STACKS_DIR = join('loopfactory', 'stacks');

export async function stack(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
  deps: StackDeps = {},
): Promise<number> {
  const [sub, ...rest] = args;
  const init = sub === 'init' ? parseInitArgs(rest) : undefined;
  if (init !== undefined)
    return initStack(init, io, cwd, env, deps.add ?? addWorktree);
  const open = sub === 'open' ? parseOpenArgs(rest) : undefined;
  if (open !== undefined) return openTask(open, io, cwd, env);
  if (sub === 'open' && (rest[0] ?? '').startsWith('--'))
    return openBranch(rest, io, cwd, env);
  if (sub === 'ready') return markReady(rest, io, cwd, env);
  if (sub === 'land') return land(rest, io, cwd, env);
  if (sub === 'delete-branch') return deleteBranch(rest, io, cwd, env);
  io.error(USAGE);
  return 2;
}

async function initStack(
  options: InitOptions,
  io: Io,
  cwd: string,
  env: Env,
  add: typeof addWorktree,
): Promise<number> {
  const paths = planPaths(options.target, cwd);
  const slug = paths === undefined ? undefined : slugOf(paths.plan);
  if (paths === undefined || slug === undefined) {
    io.error(USAGE);
    return 2;
  }
  const checked = await checkPlanFiles(paths.plan, paths.spec, DEFAULT_CAP);
  if (checked.problems.length > 0) {
    for (const problem of checked.problems) io.error(`stack init: ${problem}`);
    return 1;
  }
  const root = await mainCheckout(cwd, env);
  if (root === undefined) {
    io.error(`stack init: ${cwd} is not in a git repo`);
    return 1;
  }
  const file = await stackFile(cwd, slug, env);
  if (file === undefined || (await exists(file))) {
    io.error(`stack init: the stack ${slug} is already initialised (${file})`);
    return 1;
  }
  const entries = planStack(checked.tasks, {
    slug,
    root,
    issue: options.issue,
    type: options.type,
    base: options.base,
  });
  if (typeof entries === 'string') {
    io.error(`stack init: ${entries}`);
    return 1;
  }
  const taken = await takenProblems(entries, options.base, root, env);
  if (taken.length > 0) {
    for (const problem of taken) io.error(`stack init: ${problem}`);
    return 1;
  }
  const start = await startOf(options.base, root, env);
  const made: StackEntry[] = [];
  for (const entry of entries) {
    const name = entry.worktree.split('/').at(-1) ?? entry.id;
    const added = await add({
      name,
      branch: entry.branch,
      start: entry.stacked ? entry.base : start,
      cwd: root,
      env,
    });
    if (typeof added === 'string') {
      io.error(`stack init: ${entry.id}: ${added}`);
      const left = await rollBack([...made, entry], root, env);
      io.error(
        left.length === 0
          ? 'stack init: rolled back; nothing of the stack is left'
          : `stack init: could not remove ${left.join(', ')}`,
      );
      return 1;
    }
    made.push(entry);
  }
  const record: StackRecord = {
    slug,
    plan: relative(root, paths.plan),
    spec: relative(root, paths.spec),
    tasks: entries,
  };
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(record, undefined, 2)}\n`);
  for (const entry of entries)
    io.log(
      `${entry.id}  ${entry.branch}  → ${entry.base} (${entry.stacked ? 'stacked' : 'sibling'})  ${entry.worktree}`,
    );
  return 0;
}

/**
 * Plans the stack: per task in wave order its branch, the branch it starts
 * from, its PR base and its worktree; the reason as a string when a task
 * cannot be placed in a linear stack.
 */
export function planStack(
  tasks: readonly PlanTask[],
  options: StackOptions,
): StackEntry[] | string {
  const order = waves(tasks, Number.POSITIVE_INFINITY).flat();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const branches = new Map<string, string>();
  const entries: StackEntry[] = [];
  for (const id of order) {
    const task = byId.get(id);
    if (task === undefined) continue;
    const parent = stackParent(tasks, task);
    if (task.dependsOn.length > 0 && parent === undefined)
      return `${id} depends on ${task.dependsOn.join(' and ')}, but none of them depends on all the others: a stacked PR has one base`;
    const name = `${options.slug}-${id.toLowerCase()}`;
    const issue = options.issue === undefined ? '' : `${options.issue}-`;
    const branch = `${options.type}/${issue}${name}`;
    branches.set(id, branch);
    const parentBranch =
      parent === undefined ? undefined : branches.get(parent);
    entries.push({
      id,
      branch,
      base: parentBranch ?? options.base,
      stacked: parentBranch !== undefined,
      worktree: worktreePath(options.root, name),
      pr: undefined,
    });
  }
  return entries;
}

async function openTask(
  options: OpenOptions,
  io: Io,
  cwd: string,
  env: Env,
): Promise<number> {
  const file = await stackFile(cwd, options.slug, env);
  const record = file === undefined ? undefined : await readRecord(file);
  if (file === undefined || record === undefined) {
    io.error(`stack open: no stack ${options.slug}; run stack init first`);
    return 1;
  }
  const entry = record.tasks.find((task) => task.id === options.task);
  if (entry === undefined) {
    io.error(`stack open: ${options.task} is not in the stack ${record.slug}`);
    return 1;
  }
  if (entry.pr !== undefined) {
    io.log(`stack open: ${entry.id} already has ${entry.pr}`);
    return 0;
  }
  const result = await openPullRequest(record, entry, options.repo, env).catch(
    (error: unknown) => {
      if (!(error instanceof HostError)) throw error;
      return `${error.command}: ${lastLine(error.detail)}`;
    },
  );
  if (typeof result === 'string') {
    io.error(`stack open: ${entry.id}: ${result}`);
    return 1;
  }
  const updated: StackRecord = {
    ...record,
    tasks: record.tasks.map((task) =>
      task.id === entry.id ? { ...task, pr: result.url } : task,
    ),
  };
  await writeFile(file, `${JSON.stringify(updated, undefined, 2)}\n`);
  io.log(`stack open: ${entry.id} → ${result.url} (draft, base ${entry.base})`);
  return 0;
}

async function openPullRequest(
  record: StackRecord,
  entry: StackEntry,
  repo: string | undefined,
  env: Env,
): Promise<{ url: string } | string> {
  const below = record.tasks.find((task) => task.branch === entry.base);
  if (entry.stacked && below?.pr === undefined)
    return `open ${below?.id ?? entry.base} first: this PR is stacked on it`;
  const root = await mainCheckout(entry.worktree, env);
  if (root === undefined) return `worktree ${entry.worktree} is gone`;
  const host = await resolveHost({ cwd: root, env, repo });
  const existing = await host.openUrlOf(entry.branch);
  if (existing !== undefined) return { url: existing };
  const baseRef = entry.stacked
    ? entry.base
    : await startOf(entry.base, root, env);
  const ahead = await git(
    ['rev-list', '--count', `${baseRef}..${entry.branch}`],
    root,
    env,
  );
  if (ahead.code !== 0) return lastLine(ahead.stderr);
  if (ahead.stdout.trim() === '0')
    return 'no commit yet: the draft PR opens at the task’s first commit';
  const task = await planTask(join(root, record.plan), entry.id);
  if (task === undefined) return `${entry.id} is no longer in ${record.plan}`;
  const failed = await pushBranch(host.name, entry.branch, root, env);
  if (failed !== undefined) return failed;
  const type = entry.branch.split('/')[0] ?? 'feat';
  const url = await host.openPullRequest({
    head: entry.branch,
    base: entry.base,
    title: prTitle(type, record.slug, task),
    body: prBody(record.slug, record.plan, task, entry, below),
    isDraft: true,
  });
  return url === '' ? 'gh pr create printed no URL' : { url };
}

/** The draft PR title: a Conventional Commit header from the plan entry. */
export function prTitle(type: string, slug: string, task: PlanTask): string {
  const suffix = ` (${slug} ${task.id})`;
  const head = `${type}: `;
  const room = MAX_TITLE - head.length - suffix.length;
  const goal = lowerFirst(task.goal.replace(/\.$/, ''));
  const short =
    goal.length > room ? `${goal.slice(0, room - 1).trimEnd()}…` : goal;
  return `${head}${short}${suffix}`;
}

/** The draft PR body, generated from the plan entry and its place in the stack. */
export function prBody(
  slug: string,
  planFile: string,
  task: PlanTask,
  entry: StackEntry,
  below: StackEntry | undefined,
): string {
  const place =
    below === undefined
      ? `none; a sibling PR against \`${entry.base}\``
      : `${task.dependsOn.join(', ')}; stacked on \`${entry.base}\`${below.pr === undefined ? '' : ` (${below.pr})`}`;
  return [
    `Task ${task.id} of \`${slug}\`, from the plan \`${planFile}\`.`,
    '',
    `- **Goal:** ${task.goal}`,
    `- **Planned interface:** \`${task.interface}\``,
    `- **Files:** ${task.files.map((file) => `\`${file}\``).join(', ')}`,
    `- **Covers:** ${task.covers.length === 0 ? 'none' : task.covers.join(', ')}`,
    `- **Depends on:** ${place}`,
    '',
    'Draft: opened at the task’s first commit by `loopfactory stack open`.',
    '',
  ].join('\n');
}

/**
 * The dependency a task stacks on: the one that depends on all the others;
 * undefined without dependencies or when there is none.
 */
function stackParent(
  tasks: readonly PlanTask[],
  task: PlanTask,
): string | undefined {
  return task.dependsOn.find((candidate) =>
    task.dependsOn.every(
      (other) => other === candidate || dependsOn(tasks, candidate, other),
    ),
  );
}

/**
 * What would stop git half way: an invalid base, a branch or worktree that
 * exists, and a branch name that collides with an existing branch as a
 * folder (`feat/x` against `feat/x/y`, or `feat/x/y` against `feat/x`).
 */
async function takenProblems(
  entries: readonly StackEntry[],
  base: string,
  root: string,
  env: Env,
): Promise<string[]> {
  const problems: string[] = [];
  const valid = await git(['check-ref-format', '--branch', base], root, env);
  if (valid.code !== 0) problems.push(`--base ${base} is not a branch name`);
  const listed = await git(
    ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'],
    root,
    env,
  );
  const existing = listed.stdout.split('\n').filter((name) => name !== '');
  for (const entry of entries) {
    for (const name of existing) {
      if (name === entry.branch)
        problems.push(`branch ${entry.branch} exists already`);
      else if (
        name.startsWith(`${entry.branch}/`) ||
        entry.branch.startsWith(`${name}/`)
      )
        problems.push(`branch ${entry.branch} collides with branch ${name}`);
    }
    if (await exists(entry.worktree))
      problems.push(`${entry.worktree} exists already`);
  }
  return problems;
}

/** Removes worktrees and branches in reverse order; what could not be removed. */
async function rollBack(
  entries: readonly StackEntry[],
  root: string,
  env: Env,
): Promise<string[]> {
  const left: string[] = [];
  for (const entry of entries.toReversed()) {
    if (await exists(entry.worktree)) {
      const removed = await git(
        ['worktree', 'remove', '--force', entry.worktree],
        root,
        env,
      );
      if (removed.code !== 0) left.push(entry.worktree);
    }
    const known = await git(
      ['rev-parse', '--verify', '--quiet', `refs/heads/${entry.branch}`],
      root,
      env,
    );
    if (known.code !== 0) continue;
    const deleted = await git(['branch', '-D', entry.branch], root, env);
    if (deleted.code !== 0) left.push(entry.branch);
  }
  return left;
}

/** The stack `init` recorded for `slug`; undefined when there is none. */
export async function readStackRecord(
  cwd: string,
  slug: string,
  env: Env,
): Promise<StackRecord | undefined> {
  const file = await stackFile(cwd, slug, env);
  return file === undefined ? undefined : readRecord(file);
}

async function stackFile(
  cwd: string,
  slug: string,
  env: Env,
): Promise<string | undefined> {
  const common = await git(
    ['rev-parse', '--path-format=absolute', '--git-common-dir'],
    cwd,
    env,
  );
  if (common.code !== 0) return undefined;
  return join(common.stdout.trim(), STACKS_DIR, `${slug}.json`);
}

async function readRecord(file: string): Promise<StackRecord | undefined> {
  const text = await readFile(file, 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  const data: unknown = JSON.parse(text);
  if (
    !isRecord(data) ||
    typeof data.slug !== 'string' ||
    typeof data.plan !== 'string' ||
    typeof data.spec !== 'string' ||
    !Array.isArray(data.tasks)
  )
    return undefined;
  const tasks = data.tasks.filter(isEntry);
  if (tasks.length !== data.tasks.length) return undefined;
  return { slug: data.slug, plan: data.plan, spec: data.spec, tasks };
}

function isEntry(value: unknown): value is StackEntry {
  return (
    isRecord(value) &&
    typeof value.id === 'string' &&
    typeof value.branch === 'string' &&
    typeof value.base === 'string' &&
    typeof value.stacked === 'boolean' &&
    typeof value.worktree === 'string' &&
    (value.pr === undefined || typeof value.pr === 'string')
  );
}

async function planTask(
  planFile: string,
  id: string,
): Promise<PlanTask | undefined> {
  const spec = join(dirname(planFile), `${slugOf(planFile) ?? ''}.md`);
  const checked = await checkPlanFiles(planFile, spec, DEFAULT_CAP);
  return checked.tasks.find((task) => task.id === id);
}

function parseInitArgs(args: readonly string[]): InitOptions | undefined {
  let target: string | undefined;
  let issue: number | undefined;
  let type = 'feat';
  let base = 'main';
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = args[index + 1];
    if (arg === '--issue' && value !== undefined) {
      issue = Number(value);
      if (!Number.isInteger(issue) || issue < 1) return undefined;
      index += 1;
    } else if (arg === '--type' && value !== undefined && TYPES.has(value)) {
      type = value;
      index += 1;
    } else if (arg === '--base' && isValue(value)) {
      base = value;
      index += 1;
    } else if (
      arg !== undefined &&
      !arg.startsWith('-') &&
      target === undefined
    )
      target = arg;
    else return undefined;
  }
  return target === undefined ? undefined : { target, issue, type, base };
}

function parseOpenArgs(args: readonly string[]): OpenOptions | undefined {
  const [slug, task, flag, repo, ...extra] = args;
  if (
    slug === undefined ||
    task === undefined ||
    !SLUG.test(slug) ||
    !TASK_ID.test(task) ||
    extra.length > 0
  )
    return undefined;
  if (flag === undefined) return { slug, task, repo: undefined };
  return flag === '--repo' && isValue(repo) ? { slug, task, repo } : undefined;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

function lowerFirst(text: string): string {
  const [first = '', second = ''] = text;
  return second === second.toUpperCase() && second !== second.toLowerCase()
    ? text
    : `${first.toLowerCase()}${text.slice(1)}`;
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1) ?? '';
}

export interface StackOptions {
  readonly slug: string;
  readonly root: string;
  readonly issue: number | undefined;
  readonly type: string;
  readonly base: string;
}

export interface StackRecord {
  readonly slug: string;
  readonly plan: string;
  readonly spec: string;
  readonly tasks: readonly StackEntry[];
}

export interface StackEntry {
  readonly id: string;
  readonly branch: string;
  /** The PR base: `--base` for a sibling, the parent's branch when stacked. */
  readonly base: string;
  readonly stacked: boolean;
  readonly worktree: string;
  readonly pr: string | undefined;
}

export interface StackDeps {
  /** Adds one worktree; replaced in tests to make git fail half way. */
  readonly add?: typeof addWorktree;
}

interface InitOptions {
  readonly target: string;
  readonly issue: number | undefined;
  readonly type: string;
  readonly base: string;
}

interface OpenOptions {
  readonly slug: string;
  readonly task: string;
  readonly repo: string | undefined;
}

/** A flag value, never another flag: git and gh would read `-x` as an option. */
function isValue(value: string | undefined): value is string {
  return value !== undefined && value !== '' && !value.startsWith('-');
}
