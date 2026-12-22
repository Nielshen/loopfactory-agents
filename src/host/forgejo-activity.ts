/**
 * What Forgejo records of a repo besides its pull requests: who pushed a
 * commit, whether a merge is scheduled, which jobs its Actions ran. None of it
 * can be written over the API, so it tells what a name on a commit, or a
 * status anyone may post, does not.
 */
import { isRecord } from '../check/shared.ts';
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
  if (typeof content !== 'string' || content === '') return undefined;
  try {
    const push: unknown = JSON.parse(content);
    const head = isRecord(push) ? push.HeadCommit : undefined;
    return isRecord(head) ? head.Sha1 : undefined;
  } catch {
    return undefined;
  }
}

/** Who told Forgejo to merge PR `number` by itself once its checks pass; undefined when nobody did. */
export async function scheduledBy(
  server: Server,
  number: number,
): Promise<User | undefined> {
  const path = `repos/${server.repo}/issues/${number}/timeline`;
  const entries = await everyPage(server, path, { noHoles: true });
  const last = entries
    .filter(({ type }) => type === SCHEDULED || type === CANCELLED)
    .toSorted((a, b) => Number(b.id) - Number(a.id))[0];
  return last?.type === SCHEDULED ? userOf(path, last.user) : undefined;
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
    entries: (body) => (isRecord(body) ? body.workflow_runs : undefined),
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

type Entry = Record<string, unknown>;

export interface Job {
  /** As its status is named, after the name of the workflow. */
  readonly name: string;
  /** The number of its run, which the address of its status holds. */
  readonly run: string;
  readonly status: string;
}
