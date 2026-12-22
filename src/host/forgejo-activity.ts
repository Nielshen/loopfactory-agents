/**
 * What Forgejo records of a repo besides its pull requests: who pushed a
 * commit, whether a merge is scheduled, which jobs its Actions ran. None of it
 * can be written over the API, so it tells what a name on a commit, or a
 * status anyone may post, does not.
 */
import { isRecord } from '../check/shared.ts';
import { HostError } from './code-host.ts';
import type { User } from './code-host.ts';
import { everyPage, userOf } from './forgejo-api.ts';
import type { Server } from './forgejo-api.ts';

const SCHEDULED = 'pull_scheduled_merge';
const CANCELLED = 'pull_cancel_scheduled_merge';

/**
 * Those who made `head` the head of `branch`, by the newest pushes that did;
 * empty while no push is shown, which can lag. A deploy key pushes in the name
 * of the repo's owner, for an organisation's repo the organisation.
 */
export async function pushersOf(
  server: Server,
  branch: string,
  head: string,
): Promise<User[]> {
  const isIt = (entry: Entry): boolean =>
    entry.op_type === 'commit_repo' &&
    entry.ref_name === `refs/heads/${branch}` &&
    headIn(entry.content) === head;
  const path = `repos/${server.repo}/activities/feeds`;
  const entries = await everyPage(server, path, { noHoles: true, until: isIt });
  return entries.filter(isIt).map((entry) => {
    const { act_user_id: id, act_user: user } = entry;
    const login = isRecord(user) ? user.login : undefined;
    // The account may be gone; its number stays.
    return userOf(path, { id, login: login ?? 'an account that is gone' });
  });
}

/** The commit a push left at the head of its branch. */
function headIn(content: unknown): unknown {
  const head = recordIn(content).HeadCommit;
  return isRecord(head) ? head.Sha1 : undefined;
}

/** Who told Forgejo to merge PR `number` by itself once its checks pass; undefined when nobody did. */
export async function scheduledBy(
  server: Server,
  number: number,
): Promise<User | undefined> {
  const path = `repos/${server.repo}/issues/${number}/timeline`;
  const entries = await everyPage(server, path, {
    // Forgejo cuts the page first and then leaves out the comments on lines
    // of code and what the token may not see; an empty page is `null`.
    entries: (body) => (body === undefined ? body : (body ?? [])),
    gaps: true,
    noHoles: true,
  });
  const last = entries
    .filter(({ type }) => type === SCHEDULED || type === CANCELLED)
    .toSorted((a, b) => Number(b.id) - Number(a.id))[0];
  return last?.type === SCHEDULED ? userOf(path, last.user) : undefined;
}

/** The runs of Forgejo Actions on `sha`, for whichever branch or pull request. */
export async function runsOf(server: Server, sha: string): Promise<Run[]> {
  const path = `repos/${server.repo}/actions/runs`;
  const entries = await everyPage(server, path, {
    query: `head_sha=${sha}&`,
    entries: runsIn,
    noHoles: true,
  });
  return entries
    .filter((entry) => entry.commit_sha === sha)
    .map((entry) => {
      const { index_in_repo: number, trigger_event: event } = entry;
      const { workflow_id: file, status } = entry;
      const payload = recordIn(entry.event_payload);
      const pull = isRecord(payload.pull_request) ? payload.pull_request : {};
      const base = isRecord(pull.base) ? pull.base.ref : undefined;
      if (
        typeof number !== 'number' ||
        typeof file !== 'string' ||
        typeof event !== 'string' ||
        typeof status !== 'string'
      )
        throw new HostError(`GET ${path}`, 'returned an invalid run');
      return {
        number: String(number),
        file,
        event,
        status,
        by: userOf(path, entry.trigger_user),
        ref: payload.ref,
        pull: payload.number,
        base,
      };
    });
}

/** The record in a text of JSON; an empty one when there is none. */
function recordIn(text: unknown): Entry {
  if (typeof text !== 'string' || text === '') return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The jobs that ran on `sha`, the newest first. A job is younger than the
 * first status of its commit, posted at `since`, so reading stops there.
 */
export async function jobsOf(
  server: Server,
  sha: string,
  since: number,
): Promise<Job[]> {
  const path = `repos/${server.repo}/actions/tasks`;
  const entries = await everyPage(server, path, {
    entries: runsIn,
    noHoles: true,
    until: (entry) => Date.parse(String(entry.created_at)) < since,
  });
  return entries
    .filter((entry) => entry.head_sha === sha)
    .map(({ name, event, run_number: run, status }) => ({
      name: `/ ${String(name)} (${String(event)})`,
      run: String(run),
      status: String(status),
    }));
}

function runsIn(body: unknown): unknown {
  return isRecord(body) ? body.workflow_runs : undefined;
}

type Entry = Record<string, unknown>;

/** One run of a workflow, with what its event says of what it ran for. */
export interface Run {
  /** The number in the address of its statuses; a rerun keeps it. */
  readonly number: string;
  /** The name of the workflow's file. */
  readonly file: string;
  readonly event: string;
  readonly status: string;
  /** Whose act started it. */
  readonly by: User;
  /** Of a push, the ref. */
  readonly ref: unknown;
  /** Of an event of a pull request, its number and its base at that time. */
  readonly pull: unknown;
  readonly base: unknown;
}

export interface Job {
  /** As its status is named, after the name of the workflow. */
  readonly name: string;
  /** The number of its run, which the address of its status holds. */
  readonly run: string;
  readonly status: string;
}
