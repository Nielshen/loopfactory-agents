/**
 * The CI stubs of a product, one per server it can live on, read as YAML: a
 * comparison line by line does not see what a line of the app block does to
 * the job around it.
 */
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { isRecord } from './check/shared.ts';
import { yamlFiles } from './check/workflows.ts';

/** The CI stub of each server a product can live on. */
export const CI_STUBS = {
  github: '.github/workflows/check.yml',
  forgejo: '.forgejo/workflows/check.yml',
} as const;
/** Ends a line to libyaml, which the servers read with, but not to Bun: a comment would hide what follows. */
const HIDDEN_BREAK = /[\u0085\u2028\u2029]/;
/** The names that give a status the check's own name, on Forgejo and on GitHub. */
const CHECK_NAMES = ['check', 'check / check'];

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
      CHECK_NAMES.some((name) => canBe(nameOf(id, job), name))
    )
      return `names the job \`${id}\` so that its status can pass for the check's`;
  return Bun.deepEquals(gotRest, wantRest)
    ? undefined
    : 'changes the workflow outside its jobs';
}

/**
 * The other workflow files of `server` with a job whose status can have the
 * name of the check, one line each: the newest status of a name counts,
 * whichever file gave it.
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
    const jobs = isRecord(workflow?.jobs) ? workflow.jobs : {};
    const title = textOf(workflow?.name) ?? basename(path);
    for (const [id, job] of Object.entries(jobs)) {
      const own = nameOf(id, job);
      // Forgejo puts the workflow's name before the job's. GitHub does not, but
      // puts a calling job's name before that of the job it calls.
      const isNamesake =
        server === 'forgejo'
          ? canBe(`${title} / ${own}`, 'check / check')
          : canBe(own, 'check / check') ||
            (isRecord(job) && job.uses !== undefined && canBe(own, 'check'));
      if (isNamesake)
        found.push(
          `${path}: the status of its job \`${id}\` can pass for the check's; give it another name`,
        );
    }
  }
  return found;
}

function nameOf(id: string, job: unknown): string {
  return (isRecord(job) ? textOf(job.name) : undefined) ?? id;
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
