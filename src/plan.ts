/**
 * `loopfactory plan check` (docs/plan/planning.md, section 8): pure code over
 * the plan file `docs/specs/<slug>.plan.yaml` and its spec
 * `docs/specs/<slug>.md`.
 *
 *   loopfactory plan check <slug | plan.yaml> [--spec <spec.md>] [--cap <n>]
 *
 * It fails when the plan does not parse, when an acceptance sentence of the
 * spec is covered by no task, when `depends_on` has a cycle, or when two tasks
 * share a file while neither depends on the other (they could run in parallel
 * and conflict). Otherwise it prints the waves: each wave holds the tasks
 * whose dependencies ran in earlier waves, at most `--cap` of them (default
 * 3 workers, a laptop), in plan order.
 *
 * An acceptance sentence is a list item of the spec, bulleted or numbered,
 * that starts with its id, `AC-<n>`, bold or not: `- AC-1: …`,
 * `1. **AC-1** …`; items inside fenced code blocks do not count. Shared files
 * are compared as `src/plan/files.ts` describes.
 *
 * Exit codes: 0 plan valid, waves printed; 1 the plan has problems (each
 * printed); 2 usage error.
 */
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { Io } from './check.ts';
import { isRecord } from './check/shared.ts';
import { filesOverlap, normalizeFile } from './plan/files.ts';

/** Workers per wave when the caller names no cap. */
export const DEFAULT_CAP = 3;

const USAGE =
  'usage: loopfactory plan check <slug | plan.yaml> [--spec <spec.md>] [--cap <n>]';
const PLAN_SUFFIX = '.plan.yaml';
const SPECS_DIR = join('docs', 'specs');
/** A spec slug: names the plan, its branches and its worktrees. */
export const SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** A plan task id. */
export const TASK_ID = /^T\d+$/;
const SENTENCE_ID = /^AC-\d+$/;
const SENTENCE_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\*\*|__)?(AC-\d+)(?!\d)/;
const FENCE = /^\s*(?:```|~~~)/;
const TASK_KEYS = new Set([
  'id',
  'goal',
  'files',
  'depends_on',
  'interface',
  'covers',
]);

export async function plan(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
): Promise<number> {
  const [sub, ...rest] = args;
  const options = sub === 'check' ? parseCheckArgs(rest, cwd) : undefined;
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const result = await checkPlanFiles(options.plan, options.spec, options.cap);
  if (result.problems.length > 0) {
    for (const problem of result.problems) io.error(`plan check: ${problem}`);
    return 1;
  }
  io.log(
    `plan check: ${options.plan} ok (${result.tasks.length} tasks, cap ${options.cap})`,
  );
  for (const [index, wave] of result.waves.entries())
    io.log(`wave ${index + 1}: ${wave.join(', ')}`);
  return 0;
}

/** Reads the plan and its spec and checks them; read errors are problems. */
export async function checkPlanFiles(
  planPath: string,
  specPath: string,
  cap: number,
): Promise<PlanResult> {
  const planText = await readFile(planPath, 'utf8').catch(() => undefined);
  if (planText === undefined)
    return failed([`plan file ${planPath} not found`]);
  const specText = await readFile(specPath, 'utf8').catch(() => undefined);
  if (specText === undefined)
    return failed([`spec ${specPath} not found (the plan sits next to it)`]);
  const parsed = parsePlan(planText);
  if (parsed.tasks === undefined) return failed(parsed.problems);
  return checkPlan(parsed.tasks, sentencesOf(specText), cap);
}

/** The plan's tasks, or the reasons the text is not a valid plan file. */
export function parsePlan(text: string): ParsedPlan {
  let raw: unknown;
  try {
    raw = Bun.YAML.parse(text);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { tasks: undefined, problems: [`not YAML: ${reason}`] };
  }
  if (!isRecord(raw) || !Array.isArray(raw.tasks) || raw.tasks.length === 0)
    return {
      tasks: undefined,
      problems: ['the plan has no `tasks:` list'],
    };
  const problems: string[] = [];
  const tasks: PlanTask[] = [];
  for (const [index, entry] of raw.tasks.entries()) {
    const task = parseTask(entry, `task ${index + 1}`, problems);
    if (task !== undefined) tasks.push(task);
  }
  const seen = new Set<string>();
  for (const task of tasks) {
    if (seen.has(task.id)) problems.push(`${task.id} appears twice`);
    seen.add(task.id);
  }
  return problems.length > 0
    ? { tasks: undefined, problems }
    : { tasks, problems };
}

/** The acceptance sentence ids of a spec, in order of first appearance. */
export function sentencesOf(spec: string): string[] {
  const ids = new Set<string>();
  let fenced = false;
  for (const line of spec.split('\n')) {
    if (FENCE.test(line)) fenced = !fenced;
    const id = fenced ? undefined : SENTENCE_ITEM.exec(line)?.[1];
    if (id !== undefined) ids.add(id);
  }
  return [...ids];
}

/** Coverage, cycles, shared files and the capped waves of parsed tasks. */
export function checkPlan(
  tasks: readonly PlanTask[],
  sentences: readonly string[],
  cap: number,
): PlanResult {
  const problems = [
    ...referenceProblems(tasks, sentences),
    ...coverageProblems(tasks, sentences),
  ];
  if (problems.length > 0) return failed(problems);
  const cycle = findCycle(tasks);
  if (cycle !== undefined)
    return failed([`depends_on has a cycle: ${cycle.join(' → ')}`]);
  const shared = sharedFileProblems(tasks);
  if (shared.length > 0) return failed(shared);
  return { tasks, problems: [], waves: waves(tasks, cap) };
}

/**
 * Waves in plan order: each takes, up to `cap`, the tasks whose dependencies
 * all ran in earlier waves. The tasks must be free of cycles.
 */
export function waves(tasks: readonly PlanTask[], cap: number): string[][] {
  const done = new Set<string>();
  const left = [...tasks];
  const result: string[][] = [];
  while (left.length > 0) {
    const ready = left
      .filter((task) => task.dependsOn.every((id) => done.has(id)))
      .slice(0, cap);
    if (ready.length === 0) break;
    for (const task of ready) left.splice(left.indexOf(task), 1);
    for (const task of ready) done.add(task.id);
    result.push(ready.map((task) => task.id));
  }
  return result;
}

function parseCheckArgs(
  args: readonly string[],
  cwd: string,
): CheckOptions | undefined {
  let target: string | undefined;
  let spec: string | undefined;
  let cap = DEFAULT_CAP;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = args[index + 1];
    if (arg === '--spec' && value !== undefined) {
      spec = value.startsWith('/') ? value : join(cwd, value);
      index += 1;
    } else if (arg === '--cap' && value !== undefined) {
      cap = Number(value);
      if (!Number.isInteger(cap) || cap < 1) return undefined;
      index += 1;
    } else if (
      arg !== undefined &&
      !arg.startsWith('-') &&
      target === undefined
    )
      target = arg;
    else return undefined;
  }
  if (target === undefined) return undefined;
  const paths = planPaths(target, cwd);
  if (paths === undefined) return undefined;
  return { plan: paths.plan, spec: spec ?? paths.spec, cap };
}

/** A slug or a plan path → the plan path and the spec next to it. */
export function planPaths(
  target: string,
  cwd: string,
): { plan: string; spec: string } | undefined {
  if (SLUG.test(target))
    return {
      plan: join(cwd, SPECS_DIR, `${target}${PLAN_SUFFIX}`),
      spec: join(cwd, SPECS_DIR, `${target}.md`),
    };
  const slug = slugOf(target);
  if (slug === undefined) return undefined;
  const plan = target.startsWith('/') ? target : join(cwd, target);
  return { plan, spec: join(dirname(plan), `${slug}.md`) };
}

/** `<dir>/<slug>.plan.yaml` → `<slug>`; undefined for another name. */
export function slugOf(planPath: string): string | undefined {
  const name = basename(planPath);
  if (!name.endsWith(PLAN_SUFFIX)) return undefined;
  const slug = name.slice(0, -PLAN_SUFFIX.length);
  return SLUG.test(slug) ? slug : undefined;
}

function parseTask(
  entry: unknown,
  label: string,
  problems: string[],
): PlanTask | undefined {
  if (!isRecord(entry)) {
    problems.push(`${label} is not a mapping`);
    return undefined;
  }
  const id =
    typeof entry.id === 'string' && TASK_ID.test(entry.id)
      ? entry.id
      : undefined;
  const name = id ?? label;
  const before = problems.length;
  if (id === undefined) problems.push(`${label}: id must look like T1`);
  for (const key of Object.keys(entry))
    if (!TASK_KEYS.has(key)) problems.push(`${name}: unknown key ${key}`);
  const goal = text(entry.goal, `${name}: goal`, problems);
  const contract = text(entry.interface, `${name}: interface`, problems);
  const files = list(entry.files, `${name}: files`, problems, false);
  const deps = list(entry.depends_on, `${name}: depends_on`, problems, true);
  const covers = list(entry.covers, `${name}: covers`, problems, true);
  const normal = (files ?? []).map((file) => {
    const path = normalizeFile(file);
    if (path === undefined)
      problems.push(`${name}: file ${file} is absolute or leaves the repo`);
    return path ?? file;
  });
  if (
    problems.length > before ||
    id === undefined ||
    goal === undefined ||
    contract === undefined ||
    files === undefined ||
    deps === undefined ||
    covers === undefined
  )
    return undefined;
  return {
    id,
    goal,
    files: normal,
    dependsOn: deps,
    interface: contract,
    covers,
  };
}

function text(
  value: unknown,
  label: string,
  problems: string[],
): string | undefined {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  problems.push(`${label} must be a non-empty string`);
  return undefined;
}

function list(
  value: unknown,
  label: string,
  problems: string[],
  mayBeEmpty: boolean,
): string[] | undefined {
  if (value === undefined && mayBeEmpty) return [];
  if (
    Array.isArray(value) &&
    value.every((item) => typeof item === 'string' && item.trim() !== '') &&
    (mayBeEmpty || value.length > 0)
  )
    return value.map((item: string) => item.trim());
  problems.push(
    `${label} must be a ${mayBeEmpty ? '' : 'non-empty '}list of strings`,
  );
  return undefined;
}

function referenceProblems(
  tasks: readonly PlanTask[],
  sentences: readonly string[],
): string[] {
  const ids = new Set(tasks.map((task) => task.id));
  const known = new Set(sentences);
  const problems: string[] = [];
  for (const task of tasks) {
    for (const dep of task.dependsOn) {
      if (dep === task.id) problems.push(`${task.id} depends on itself`);
      else if (!ids.has(dep))
        problems.push(`${task.id} depends on ${dep}, which is not in the plan`);
    }
    for (const sentence of task.covers) {
      if (!SENTENCE_ID.test(sentence))
        problems.push(`${task.id} covers ${sentence}: not an AC-<n> id`);
      else if (!known.has(sentence))
        problems.push(
          `${task.id} covers ${sentence}, which is not in the spec`,
        );
    }
  }
  return problems;
}

function coverageProblems(
  tasks: readonly PlanTask[],
  sentences: readonly string[],
): string[] {
  if (sentences.length === 0)
    return ['the spec lists no acceptance sentence (`- AC-1: …`)'];
  const covered = new Set(tasks.flatMap((task) => task.covers));
  return sentences
    .filter((sentence) => !covered.has(sentence))
    .map((sentence) => `${sentence} is covered by no task`);
}

/** One cycle as a path that ends where it starts, or undefined. */
function findCycle(tasks: readonly PlanTask[]): string[] | undefined {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const finished = new Set<string>();
  const path: string[] = [];
  const visit = (id: string): string[] | undefined => {
    const open = path.indexOf(id);
    if (open !== -1) return [...path.slice(open), id];
    if (finished.has(id)) return undefined;
    path.push(id);
    for (const dep of byId.get(id)?.dependsOn ?? []) {
      const cycle = visit(dep);
      if (cycle !== undefined) return cycle;
    }
    path.pop();
    finished.add(id);
    return undefined;
  };
  for (const task of tasks) {
    const cycle = visit(task.id);
    if (cycle !== undefined) return cycle;
  }
  return undefined;
}

function sharedFileProblems(tasks: readonly PlanTask[]): string[] {
  const problems: string[] = [];
  for (const [index, first] of tasks.entries()) {
    for (const second of tasks.slice(index + 1)) {
      const shared = first.files.filter((file) =>
        second.files.some((other) => filesOverlap(file, other)),
      );
      if (
        shared.length > 0 &&
        !dependsOn(tasks, first.id, second.id) &&
        !dependsOn(tasks, second.id, first.id)
      )
        problems.push(
          `${first.id} and ${second.id} both touch ${shared.join(', ')} but neither depends on the other`,
        );
    }
  }
  return problems;
}

/** Whether `from` depends on `to`, directly or through other tasks. */
export function dependsOn(
  tasks: readonly PlanTask[],
  from: string,
  to: string,
): boolean {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const seen = new Set<string>();
  const stack = [...(byId.get(from)?.dependsOn ?? [])];
  while (stack.length > 0) {
    const id = stack.pop();
    if (id === undefined || seen.has(id)) continue;
    if (id === to) return true;
    seen.add(id);
    stack.push(...(byId.get(id)?.dependsOn ?? []));
  }
  return false;
}

function failed(problems: readonly string[]): PlanResult {
  return { tasks: [], problems, waves: [] };
}

export interface PlanResult {
  readonly tasks: readonly PlanTask[];
  readonly problems: readonly string[];
  readonly waves: readonly (readonly string[])[];
}

interface ParsedPlan {
  readonly tasks: readonly PlanTask[] | undefined;
  readonly problems: readonly string[];
}

export interface PlanTask {
  readonly id: string;
  readonly goal: string;
  readonly files: readonly string[];
  readonly dependsOn: readonly string[];
  readonly interface: string;
  readonly covers: readonly string[];
}

interface CheckOptions {
  readonly plan: string;
  readonly spec: string;
  readonly cap: number;
}
