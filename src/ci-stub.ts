/**
 * The CI stubs of a product, one per server it can live on, read as YAML: a
 * comparison line by line does not see what a line of the app block does to
 * the job around it.
 */
import { isRecord } from './check/shared.ts';

/** The CI stub of each server a product can live on. */
export const CI_STUBS = {
  github: '.github/workflows/check.yml',
  forgejo: '.forgejo/workflows/check.yml',
} as const;

/**
 * What the app block of `actual` changes beside adding jobs of its own, as the
 * end of a sentence about the block; undefined when nothing.
 */
export function appBlockProblem(
  generated: string,
  actual: string,
): string | undefined {
  const want = parsed(generated);
  const got = parsed(actual);
  if (got === undefined) return 'makes the file unreadable';
  const { jobs: wantJobs, ...wantRest } = want ?? {};
  const { jobs: gotJobs, ...gotRest } = got;
  const check = (jobs: unknown): unknown =>
    isRecord(jobs) ? jobs.check : undefined;
  if (!Bun.deepEquals(check(gotJobs), check(wantJobs)))
    return 'changes the job `check`';
  return Bun.deepEquals(gotRest, wantRest)
    ? undefined
    : 'changes the workflow outside its jobs';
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
