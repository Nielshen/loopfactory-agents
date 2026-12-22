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
import type { Checks, Landing, User } from './code-host.ts';
import { jobsOf } from './forgejo-activity.ts';
import type { Job } from './forgejo-activity.ts';
import { everyPage, ok, request, userOf } from './forgejo-api.ts';
import type { Server } from './forgejo-api.ts';

/** The ends of a job whose status is a success. */
const PASSED: ReadonlySet<string> = new Set(['success', 'skipped']);
/** What Forgejo Actions says of a job that waits for another one. */
const NOT_STARTED = 'Blocked by required conditions';

/**
 * The statuses of `sha` in one word, those `base` requires included, and how
 * many names have one that counts. A success that does not count stops where
 * nothing else speaks for its name; elsewhere it is left out.
 */
export async function checksOf(
  server: Server,
  sha: string,
  base: string,
  { refusal }: Landing,
): Promise<Judged> {
  const path = `repos/${server.repo}/commits/${sha}/statuses`;
  const statuses = await statusesOf(server, path);
  const required = await requiredBy(server, base);
  const judge = (jobs?: readonly Job[]): Judged => {
    const found = [...Map.groupBy(statuses, ({ context }) => context).values()]
      .map((ofName) => wordsOn(ofName, refusal, jobs))
      .reduce(
        (all, words) => ({
          counted: [...all.counted, ...words.counted],
          ignored: [...all.ignored, ...words.ignored],
        }),
        { counted: [], ignored: [] },
      );
    const missing = required.filter(
      (pattern) => !found.counted.some(({ context }) => pattern.test(context)),
    );
    const alone = found.ignored.find(
      ({ context }) =>
        found.counted.length === 0 ||
        missing.some((pattern) => pattern.test(context)),
    );
    if (alone !== undefined)
      throw new HostError(
        `GET ${path}`,
        `the success of "${alone.context}" does not count: ${alone.why}`,
      );
    const is = (word: string): boolean =>
      found.counted.some(({ state }) => state === word);
    const red = found.counted.some(
      ({ state }) => state !== 'success' && state !== 'pending',
    );
    // No status at all is not a green one: the runner may not have started.
    const waiting =
      found.counted.length === 0 || missing.length > 0 || is('pending');
    return {
      checks: red ? 'failure' : waiting ? 'pending' : 'success',
      checkCount: new Set(found.counted.map(({ context }) => context)).size,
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
 * What the statuses of one name say, the newest first. The newest of each
 * poster counts, so a green one takes back only a red one of the same poster.
 * One of an account whose work may not land counts only against the merge.
 */
function wordsOn(
  statuses: readonly Status[],
  refusal: Landing['refusal'],
  jobs: readonly Job[] | undefined,
): Words {
  const counted: Status[] = [];
  const ignored: Ignored[] = [];
  const byPoster = Map.groupBy(statuses, ({ poster }) => poster?.id);
  for (const [id, own] of byPoster) {
    const [newest] = own;
    if (newest === undefined) continue;
    const { context, poster } = newest;
    if (id === undefined) {
      const word = wordOfActions(own, jobs);
      if (word !== undefined) counted.push(word);
      if (word !== newest)
        ignored.push({ context, why: 'no job of Forgejo Actions shows it' });
      continue;
    }
    const why = poster === undefined ? undefined : refusal(poster);
    if (why === undefined || newest.state !== 'success') counted.push(newest);
    else
      ignored.push({
        context,
        why: `${poster?.login ?? ''} (user ID ${id}) posted it, who ${why}`,
      });
  }
  return { counted, ignored };
}

/**
 * Of the statuses without a poster the newest that Forgejo Actions posted.
 * Those of an account that is gone look the same, and it could choose every
 * word of them, so a success needs a job that ended so. Without `jobs` each is
 * taken at its word.
 */
function wordOfActions(
  statuses: readonly Status[],
  jobs: readonly Job[] | undefined,
): Status | undefined {
  const isShown = (status: Status): boolean =>
    jobs === undefined || PASSED.has(jobBehind(status, jobs)?.status ?? '');
  const [newest] = statuses;
  // A job that is skipped with the one it needs never starts: no job shows it.
  const isSkipped = newest?.state === 'success' && !isShown(newest);
  return statuses.find((status) =>
    status.state === 'success'
      ? isShown(status)
      : !isSkipped || status.description !== NOT_STARTED,
  );
}

/** The newest job a status can stem from; of two names that fit, the longer. */
function jobBehind(status: Status, jobs: readonly Job[]): Job | undefined {
  const run = /\/actions\/runs\/(\d+)\/jobs\/\d+$/.exec(status.address)?.[1];
  return jobs
    .filter((job) => job.run === run && status.context.endsWith(job.name))
    .toSorted((a, b) => b.name.length - a.name.length)[0];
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
        description: String(entry.description),
        address: String(entry.target_url),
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

interface Words {
  readonly counted: readonly Status[];
  /** Successes that do not count. */
  readonly ignored: readonly Ignored[];
}

interface Ignored {
  readonly context: string;
  readonly why: string;
}

interface Status {
  /** Counts up per commit. */
  readonly id: number;
  readonly context: string;
  readonly state: string;
  readonly description: string;
  readonly address: string;
  /** When, in milliseconds. */
  readonly posted: number;
  /** Undefined for Forgejo Actions, and for an account that is gone. */
  readonly poster: User | undefined;
}
