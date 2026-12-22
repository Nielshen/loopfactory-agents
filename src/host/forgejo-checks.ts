/**
 * The checks of a commit on Forgejo: its statuses, and those the target
 * branch's protection requires. Anything but a success stops a merge: a
 * status of another word, a required one that nobody posted, an answer that
 * cannot be read. Anyone who may write to the repo can post a status under any
 * name, and to the server the newest one of a name is right; here a success
 * counts only from Forgejo Actions itself or an account whose work may land.
 */
import { isRecord } from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type { Checks, Landing, PullRequest, User } from './code-host.ts';
import { jobsOf, runsOf } from './forgejo-activity.ts';
import type { Job, Run } from './forgejo-activity.ts';
import { everyPage, ok, request, userOf } from './forgejo-api.ts';
import type { Server } from './forgejo-api.ts';

/** The ends of a job, and of a run, whose status is a success. */
const PASSED: ReadonlySet<string> = new Set(['success', 'skipped']);
/** The address of a job, which its statuses carry. */
const RUN = /\/actions\/runs\/(\d+)\/jobs\/\d+$/;
const PULL_EVENTS: ReadonlySet<string> = new Set([
  'pull_request',
  'pull_request_target',
]);
/** A run in one of these has not ended. */
const RUNNING: ReadonlySet<string> = new Set(['waiting', 'running', 'blocked']);

/**
 * The checks of the head of `pr` in one word, those its base requires
 * included, and how many names have a status that counts. A success that does
 * not count stops where nothing else speaks for its name; elsewhere it is left
 * out.
 */
export async function checksOf(
  server: Server,
  pr: PullRequest,
  { refusal, hasActions }: Landing,
): Promise<Judged> {
  const { headRefOid: sha, baseRefName: base } = pr;
  const path = `repos/${server.repo}/commits/${sha}/statuses`;
  const statuses = await statusesOf(server, path);
  const required = await requiredBy(server, base);
  const runs = hasActions ? await runsOf(server, sha) : [];
  const own = runsFor(pr, runs, refusal);
  const judge = (jobs?: readonly Job[]): Judged => {
    const counted: Status[] = [];
    const ignored: Ignored[] = [];
    for (const status of newestOfEach(statuses)) {
      const why = objection(status, { refusal, runs, own, jobs });
      if (why === undefined) counted.push(status);
      else if (status.state === 'success')
        ignored.push({ context: status.context, why });
    }
    const missing = required.filter(
      (pattern) => !counted.some(({ context }) => pattern.test(context)),
    );
    const alone = ignored.find(
      ({ context }) =>
        counted.length === 0 ||
        missing.some((pattern) => pattern.test(context)),
    );
    if (alone !== undefined)
      throw new HostError(
        `GET ${path}`,
        `the success of "${alone.context}" does not count: ${alone.why}`,
      );
    // A run speaks for itself too: a status can be posted over its own.
    const words = [
      ...counted.map(({ state }) => state),
      ...own.map(({ status }) => wordOf(status)),
    ];
    const red = words.some((word) => word !== 'success' && word !== 'pending');
    const waiting =
      // No status at all is not a green one: the runner may not have started.
      counted.length === 0 || missing.length > 0 || words.includes('pending');
    return {
      checks: red ? 'failure' : waiting ? 'pending' : 'success',
      checkCount: new Set(counted.map(({ context }) => context)).size,
    };
  };
  const first = judge();
  // Which jobs ran is asked only once their word decides.
  if (
    first.checks !== 'success' ||
    statuses.every(({ poster }) => poster !== undefined)
  )
    return first;
  const since = Math.min(...statuses.map(({ posted }) => posted));
  return judge(await jobsOf(server, sha, since));
}

/**
 * The runs that speak for `pr`. A run hangs on a commit, and anyone who may
 * write can bring the same commit to a branch and a base of their own. So only
 * a run of this pull request with the base it has now counts, or of a push to
 * its branch, and none that somebody started whose work may not land: they can
 * set another base for a while, too. Of the runs of one workflow file for one
 * event the newest counts.
 */
function runsFor(
  pr: PullRequest,
  runs: readonly Run[],
  refusal: Landing['refusal'],
): Run[] {
  const isFor = ({ event, ref, pull, base }: Run): boolean => {
    if (event === 'push') return ref === `refs/heads/${pr.headRefName}`;
    return (
      PULL_EVENTS.has(event) && pull === pr.number && base === pr.baseRefName
    );
  };
  const newest = new Map<string, Run>();
  for (const run of runs) {
    if (!isFor(run) || refusal(run.by) !== undefined) continue;
    const key = `${run.event} ${run.file}`;
    const known = newest.get(key);
    if (known === undefined || Number(known.number) < Number(run.number))
      newest.set(key, run);
  }
  return [...newest.values()];
}

/**
 * The newest status of each name by each poster, so a green one takes back
 * only a red one of the same poster. Without a poster, each run is one.
 */
function newestOfEach(statuses: readonly Status[]): readonly Status[] {
  const byPoster = Map.groupBy(statuses, ({ context, poster, run }) =>
    JSON.stringify([context, poster?.id ?? `run ${run ?? ''}`]),
  );
  return [...byPoster.values()].flatMap(([newest]) => newest ?? []);
}

/**
 * Why `status` does not count; undefined when it does. One of an account whose
 * work may not land counts only against the merge. One without a poster is of
 * Forgejo Actions or of an account that is gone, which could choose every word
 * of it: so a success needs a job that ended so, once `jobs` are known.
 */
function objection(status: Status, known: Known): string | undefined {
  const { poster, state, run: number } = status;
  const isGreen = state === 'success';
  if (poster !== undefined) {
    const why = known.refusal(poster);
    return why === undefined || !isGreen
      ? undefined
      : `${poster.login} (user ID ${poster.id}) posted it, who ${why}`;
  }
  if (known.own.some((run) => run.number === number))
    return !isGreen || known.jobs === undefined || isShown(status, known.jobs)
      ? undefined
      : 'no job of Forgejo Actions shows it';
  if (known.runs.some((run) => run.number === number))
    return `run ${number ?? ''} of Forgejo Actions is not the newest one for this pull request and its current base by someone whose work may land; closing and reopening it, or a push, starts one`;
  return isGreen ? 'no run of Forgejo Actions shows it' : undefined;
}

/** Whether the newest job that `status` can stem from passed; of two names that fit, the longer is meant. */
function isShown({ context, run }: Status, jobs: readonly Job[]): boolean {
  const [job] = jobs
    .filter((entry) => entry.run === run && context.endsWith(entry.name))
    .toSorted((a, b) => b.name.length - a.name.length);
  return PASSED.has(job?.status ?? '');
}

function wordOf(status: string): string {
  if (PASSED.has(status)) return 'success';
  return RUNNING.has(status) ? 'pending' : status;
}

/** Every status of a commit, the newest first. */
async function statusesOf(server: Server, path: string): Promise<Status[]> {
  const entries = await everyPage(server, path, {
    // Newest first by their number: Forgejo's names for the two orders are swapped.
    query: 'sort=leastindex&',
    noHoles: true,
  });
  return entries
    .map((entry) => {
      const { id, context, status, creator } = entry;
      const posted = Date.parse(String(entry.created_at));
      if (
        typeof id !== 'number' ||
        typeof context !== 'string' ||
        typeof status !== 'string' ||
        Number.isNaN(posted)
      )
        throw new HostError(`GET ${path}`, 'returned an invalid status');
      return {
        id,
        context,
        state: status,
        run: RUN.exec(String(entry.target_url))?.[1],
        posted,
        poster: isNothing(creator) ? undefined : userOf(path, creator),
      };
    })
    .toSorted((a, b) => b.id - a.id);
}

function isNothing(value: unknown): boolean {
  return (value ?? undefined) === undefined;
}

/** The names of the statuses that the protection of `branch` requires, as patterns. */
async function requiredBy(server: Server, branch: string): Promise<RegExp[]> {
  const path = `repos/${server.repo}/branches/${encodeURIComponent(branch)}`;
  const { body } = ok(await request(server, 'GET', path));
  if (!isRecord(body) || typeof body.enable_status_check !== 'boolean')
    throw new HostError(`GET ${path}`, 'returned an invalid branch');
  if (!body.enable_status_check) return [];
  const names = body.status_check_contexts ?? [];
  if (!Array.isArray(names))
    throw new HostError(`GET ${path}`, 'returned invalid required checks');
  return names.map((name: unknown) => {
    // Forgejo's globs know more than `*` and `?`; one we cannot read is no pass.
    if (typeof name !== 'string' || /[[\]{}\\]/.test(name))
      throw new HostError(
        `GET ${path}`,
        `requires a check by a pattern that cannot be read (${String(name)})`,
      );
    const source = name
      .replaceAll(/[.+^$()|/]/g, String.raw`\$&`)
      .replaceAll('*', '.*')
      .replaceAll('?', '.');
    return new RegExp(`^${source}$`, 's');
  });
}

interface Judged {
  readonly checks: Checks;
  readonly checkCount: number;
}

interface Known {
  readonly refusal: Landing['refusal'];
  /** Every run on the commit, and those that speak for the pull request. */
  readonly runs: readonly Run[];
  readonly own: readonly Run[];
  readonly jobs: readonly Job[] | undefined;
}

/** A success that does not count. */
interface Ignored {
  readonly context: string;
  readonly why: string;
}

interface Status {
  /** Counts up per commit. */
  readonly id: number;
  readonly context: string;
  readonly state: string;
  /** The number of the run its address names. */
  readonly run: string | undefined;
  /** When, in milliseconds. */
  readonly posted: number;
  /** Undefined for Forgejo Actions, and for an account that is gone. */
  readonly poster: User | undefined;
}
