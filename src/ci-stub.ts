/**
 * The CI stubs of a product, one per server it can live on, read as YAML: a
 * comparison line by line does not see what a line of the app block does to
 * the job around it.
 */
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isRecord } from './check/shared.ts';
import { triggersOf, yamlFiles } from './check/workflows.ts';

/** The CI stub of each server a product can live on. */
export const CI_STUBS = {
  github: '.github/workflows/check.yml',
  forgejo: '.forgejo/workflows/check.yml',
} as const;
/** Ends a line to libyaml, which the servers read with, but not to Bun: a comment would hide what follows. */
const HIDDEN_BREAK = /[\u0085\u2028\u2029]/;
/** The names that give a status the check's own name, on Forgejo and on GitHub. */
const CHECK_NAMES = ['check', 'check / check'];
/** An expression that is one value of the job's matrix, and the value's path in it. */
const MATRIX_VALUE = /\$\{\{\s*matrix\.([\w-]+(?:\.[\w-]+)*)\s*\}\}/g;
/** The most jobs GitHub makes of one matrix; a larger one is not read. */
const MATRIX_LIMIT = 256;

/**
 * What the app block of `actual` changes beside adding jobs of its own, as the
 * end of a sentence about the block; undefined when nothing.
 */
export function appBlockProblem(
  generated: string,
  actual: string,
): string | undefined {
  if (HIDDEN_BREAK.test(actual))
    return 'holds a line break that the server and this rule read differently (U+0085, U+2028 or U+2029)';
  const want = parsed(generated);
  const got = parsed(actual);
  if (got === undefined) return 'makes the file unreadable';
  const { jobs: wantJobs, ...wantRest } = want ?? {};
  const { jobs: gotJobs, ...gotRest } = got;
  const check = (jobs: unknown): unknown =>
    isRecord(jobs) ? jobs.check : undefined;
  if (!Bun.deepEquals(check(gotJobs), check(wantJobs)))
    return 'changes the job `check`';
  for (const [id, job] of Object.entries(isRecord(gotJobs) ? gotJobs : {}))
    if (
      id !== 'check' &&
      namesOf(id, job).some((own) =>
        CHECK_NAMES.some((name) => canBe(own, name)),
      )
    )
      return `names the job \`${id}\` so that its status can pass for the check's`;
  return Bun.deepEquals(gotRest, wantRest)
    ? undefined
    : 'changes the workflow outside its jobs';
}

/**
 * The other workflow files of `server` with a job whose status can have the
 * name of the check, one line each: the newest status of a name counts,
 * whichever file gave it. A workflow that runs only on a schedule or for a
 * tag is left out: its status does not normally land on the head of a pull
 * request, though somebody can put a tag there.
 */
export async function namesakes(
  root: string,
  server: Server,
): Promise<string[]> {
  const stub = CI_STUBS[server];
  const dir = dirname(stub);
  const found: string[] = [];
  for (const name of await yamlFiles(join(root, dir), server === 'forgejo')) {
    const path = `${dir}/${name}`;
    if (path === stub) continue;
    const workflow = parsed(await readFile(join(root, path), 'utf8'));
    if (isOffPulls(workflow?.on)) continue;
    const jobs = isRecord(workflow?.jobs) ? workflow.jobs : {};
    const title = textOf(workflow?.name) ?? basename(path);
    for (const [id, job] of Object.entries(jobs)) {
      const calls = isRecord(job) && job.uses !== undefined;
      // Forgejo puts the workflow's name before the job's. GitHub does not, but
      // puts a calling job's name before that of the job it calls.
      const isNamesake = namesOf(id, job).some((own) =>
        server === 'forgejo'
          ? canBe(`${title} / ${own}`, 'check / check')
          : canBe(own, 'check / check') || (calls && canBe(own, 'check')),
      );
      if (isNamesake)
        found.push(
          `${path}: the status of its job \`${id}\` can pass for the check's; give it another name`,
        );
    }
  }
  return found;
}

/** Whether nothing but a schedule or the push of a tag starts a workflow with these triggers. */
function isOffPulls(on: unknown): boolean {
  const triggers = triggersOf(on);
  const push = isRecord(on) ? on.push : undefined;
  const isTagPush =
    isRecord(push) &&
    Object.keys(push).join() === 'tags' &&
    [push.tags].flat().some((tag) => textOf(tag) !== undefined);
  return (
    triggers.length > 0 &&
    triggers.every(
      (trigger) => trigger === 'schedule' || (trigger === 'push' && isTagPush),
    )
  );
}

/**
 * The names a job can have: one per combination of its matrix, with the
 * values filled in. What the file does not say stays an expression.
 */
function namesOf(id: string, job: unknown): string[] {
  const name = isRecord(job) ? textOf(job.name) : undefined;
  if (!isRecord(job) || name === undefined) return [id];
  const strategy = isRecord(job.strategy) ? job.strategy : {};
  return combinations(strategy.matrix).map((values) => {
    const filled = name.replace(MATRIX_VALUE, (open, path: string) => {
      let value: unknown = values;
      for (const key of path.split('.'))
        value = isRecord(value) ? value[key] : undefined;
      return ['string', 'number', 'boolean'].includes(typeof value)
        ? String(value)
        : open;
    });
    return filled.trim() === '' ? id : filled;
  });
}

/**
 * The combinations of a matrix that is written out; one without values for
 * any other. `exclude` is not read, so there can be some too many.
 */
function combinations(matrix: unknown): Record<string, unknown>[] {
  const { include = [], exclude: _, ...lists } = isRecord(matrix) ? matrix : {};
  let all: Record<string, unknown>[] = [{}];
  for (const [key, list] of Object.entries(lists)) {
    const size = Array.isArray(list) ? all.length * list.length : 0;
    if (!Array.isArray(list) || size === 0 || size > MATRIX_LIMIT) return [{}];
    all = all.flatMap((one) =>
      list.map((value: unknown) => ({ ...one, [key]: value })),
    );
  }
  if (!Array.isArray(include) || !include.every(isRecord)) return [{}];
  if (Object.keys(lists).length === 0)
    return include.length > 0 ? include : all;
  // As the servers do it: an entry that contradicts no list adds its values to
  // each combination it fits, any other is a combination of its own.
  const added: Record<string, unknown>[] = [];
  for (const entry of include) {
    const fits = (one: Record<string, unknown>): boolean =>
      Object.keys(lists).every(
        (key) => !(key in entry) || Bun.deepEquals(entry[key], one[key]),
      );
    if (!all.some(fits)) added.push(entry);
    all = all.map((one) => (fits(one) ? { ...one, ...entry } : one));
  }
  return [...all, ...added];
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** Whether `text` is `name`, or can become it once the server fills in its expressions. */
function canBe(text: string, name: string): boolean {
  const start = text.indexOf('${{');
  if (start === -1) return text.trim() === name;
  const before = text.slice(0, start).trimStart();
  const after = text.slice(text.lastIndexOf('}}') + 2).trimEnd();
  return name.startsWith(before) && name.endsWith(after);
}

/**
 * What `written` would take away from `existing`, a workflow that somebody
 * wrote or extended by hand: the names of the jobs it lacks, or the file
 * itself when it has no app block. Empty when nothing is lost.
 */
export function lostBy(
  written: string,
  existing: string,
  isOurs: boolean,
): string[] {
  const kept = new Set(jobNames(written));
  const lost = jobNames(existing).filter((name) => !kept.has(name));
  return lost.length > 0 || isOurs ? lost : ['check'];
}

function jobNames(text: string): string[] {
  const jobs = parsed(text)?.jobs;
  return isRecord(jobs) ? Object.keys(jobs) : [];
}

/** The one mapping of a workflow; undefined for anything else. */
function parsed(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = Bun.YAML.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

export type Server = keyof typeof CI_STUBS;
