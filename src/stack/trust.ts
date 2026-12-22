/**
 * Who `stack merge` lands work for (docs/plan/security.md, section 14.1): the
 * repo owner and the user IDs of `trustedAccounts` in `harness.config.ts`.
 * Trust goes by numeric user ID, never by login, which can be renamed and
 * taken over. A PR by anyone else, or whose head commit someone else pushed,
 * is refused: the owner merges a foreign PR himself, after approving it in
 * `trust-gate`. GitHub does not say who pushed a commit on the PR; the
 * repository activity of its branch does (`GET /repos/{owner}/{repo}/activity`).
 *
 * On Forgejo the organisation that owns the repo is the boundary
 * (docs/specs/forgejo.md): only in a private repo, only for an author who is a
 * member of it and, when `trustedAccounts` names anyone, is listed there too.
 * The same holds for who pushed the head, which the repository's activity says
 * (`GET /repos/{owner}/{repo}/activities/feeds`), and nobody may have told
 * Forgejo to merge the PR by itself.
 */
import { isRecord } from '../check/shared.ts';
import { HostError } from '../host/code-host.ts';
import type { ForgejoHost, Host, Landing, User } from '../host/code-host.ts';
import { runGh } from '../host/github.ts';
import type { Gh } from '../host/github.ts';
import { StackStop } from './merge-git.ts';

/** The activities that put a commit at a branch's head. */
const PUSHES = new Set(['push', 'force_push', 'branch_creation']);

/** Who may land work on `host`; `extra` are the `trustedAccounts`. */
export function trustOn(
  host: Host,
  gh: Gh,
  extra: readonly number[],
  polls: Polls,
): Trust {
  if (host.name === 'Forgejo') return forgejoTrust(host, polls);
  let trusted: ReadonlySet<number> = new Set();
  return {
    prepare: async () => {
      trusted = await trustedIds(gh, extra);
    },
    refuseAuthor: async (number) => refuseForeignAuthor(gh, number, trusted),
    refusePusher: async (push) =>
      refuseForeignPusher({ gh, host, trusted, push, polls }),
  };
}

function forgejoTrust(host: ForgejoHost, polls: Polls): Trust {
  const landing = async (): Promise<Landing> =>
    read('who may land work', host.landing);
  // Forgejo would merge it by itself, without any of the checks here.
  const refuseScheduled = async (number: number): Promise<void> => {
    const user = await read(`the timeline of #${number}`, async () =>
      host.scheduledBy(number),
    );
    if (user !== undefined)
      throw new StackStop(
        `${user.login} told Forgejo to merge #${number} once its checks pass, and a push does not end that; cancel it on the page of #${number} (or with DELETE repos/{owner}/{repo}/pulls/${number}/merge), then run again`,
      );
  };
  return {
    prepare: async () => {
      if (!(await landing()).isPrivate)
        throw new StackStop(
          'the repo is public; on Forgejo stack merge lands work only in a private one',
        );
    },
    refuseAuthor: async (number) => {
      const author = await read(`the author of #${number}`, async () =>
        host.authorOf(number),
      );
      const why = (await landing()).refusal(author);
      if (why !== undefined)
        throw new StackStop(
          `#${number} is by ${author.login} (user ID ${author.id}), who ${why}; stack merge never merges it. The owner reviews it and merges it himself.`,
        );
      await refuseScheduled(number);
    },
    refusePusher: async (push) => {
      const { number, branch, head } = push;
      const pushers = await polled(polls, async () => {
        const found = await read(`who pushed ${branch}`, async () =>
          host.pushersOf(branch, head),
        );
        return found.length === 0 ? undefined : found;
      });
      if (pushers === undefined) throw unknownPusher(host, push);
      const { refusal } = await landing();
      for (const { login, id } of pushers) {
        const why = refusal({ login, id });
        if (why !== undefined)
          throw new StackStop(
            `${login} (user ID ${id}) pushed ${head.slice(0, 12)}, the head of #${number}, and ${why}; stack merge never merges it. A deploy key pushes in the name of the repo's owner.`,
          );
      }
      await refuseScheduled(number);
    },
  };
}

async function read<T>(what: string, ask: () => Promise<T>): Promise<T> {
  try {
    return await ask();
  } catch (error) {
    if (!(error instanceof HostError)) throw error;
    throw new StackStop(`cannot read ${what} from Forgejo:\n${error.message}`);
  }
}

/** The repo owner's user ID and `extra`; `gh` fills in the repo. */
async function trustedIds(
  gh: Gh,
  extra: readonly number[],
): Promise<ReadonlySet<number>> {
  const repo = await apiJson(gh, 'repos/{owner}/{repo}', 'the repo owner');
  const owner = userOf(isRecord(repo) ? repo.owner : undefined);
  if (owner === undefined)
    throw new StackStop('GitHub names no owner of the repo');
  return new Set([owner.id, ...extra]);
}

/** Refuses PR `number` unless its author is trusted. */
async function refuseForeignAuthor(
  gh: Gh,
  number: number,
  trusted: ReadonlySet<number>,
): Promise<void> {
  const pull = await apiJson(
    gh,
    `repos/{owner}/{repo}/pulls/${number}`,
    `the author of #${number}`,
  );
  const author = userOf(isRecord(pull) ? pull.user : undefined);
  if (author === undefined || !trusted.has(author.id))
    throw new StackStop(
      `#${number} is by ${author?.login ?? 'an unknown author'}, not the owner or a trusted account; stack merge never merges it. The owner reviews it, approves it in trust-gate and merges it himself.`,
    );
}

/**
 * Refuses unless a trusted user pushed `head` to `branch`. The activity can
 * lag a fresh push, so it is read up to `tries` times.
 */
async function refuseForeignPusher(options: {
  readonly gh: Gh;
  readonly host: Host;
  readonly trusted: ReadonlySet<number>;
  readonly push: Push;
  readonly polls: Polls;
}): Promise<void> {
  const { gh, host, trusted, push, polls } = options;
  const { number, branch, head } = push;
  const ref = encodeURIComponent(`refs/heads/${branch}`);
  const pusher = await polled(polls, async () =>
    pusherIn(
      await apiJson(
        gh,
        `repos/{owner}/{repo}/activity?ref=${ref}&per_page=100`,
        `the activity of ${branch}`,
      ),
      head,
    ),
  );
  if (pusher === undefined) throw unknownPusher(host, push);
  if (!trusted.has(pusher.id))
    throw new StackStop(
      `${pusher.login} pushed ${head.slice(0, 12)}, the head of #${number}, and is not the owner or a trusted account; stack merge never merges it`,
    );
}

/** What `ask` finds, asked up to `tries` times. */
async function polled<T>(
  { sleep, tries, pollMs }: Polls,
  ask: () => Promise<T | undefined>,
): Promise<T | undefined> {
  let found = await ask();
  for (let tried = 1; tried < tries && found === undefined; tried += 1) {
    await sleep(pollMs);
    found = await ask();
  }
  return found;
}

function unknownPusher(host: Host, { number, branch, head }: Push): StackStop {
  return new StackStop(
    `${host.name}'s activity of ${branch} does not say who pushed ${head.slice(0, 12)}, the head of #${number}; run again later${host.name === 'Forgejo' ? ". The activity of a member who hides it is shown only to that member's token and an admin's" : ''}`,
  );
}

/** The actor of the newest push activity whose `after` is `head`. */
export function pusherIn(activities: unknown, head: string): User | undefined {
  if (!Array.isArray(activities)) return undefined;
  for (const entry of activities) {
    if (
      isRecord(entry) &&
      entry.after === head &&
      typeof entry.activity_type === 'string' &&
      PUSHES.has(entry.activity_type)
    ) {
      const actor = userOf(entry.actor);
      if (actor !== undefined) return actor;
    }
  }
  return undefined;
}

async function apiJson(gh: Gh, path: string, what: string): Promise<unknown> {
  const answer = await runGh(gh, ['api', path]);
  if (answer.code !== 0)
    throw new StackStop(
      `cannot read ${what} from GitHub:\n${answer.stderr.trim()}`,
    );
  try {
    const parsed: unknown = JSON.parse(answer.stdout);
    return parsed;
  } catch {
    throw new StackStop(`GitHub's answer for ${what} is not JSON`);
  }
}

/** A user with a numeric ID; the login is only for messages. */
function userOf(value: unknown): User | undefined {
  if (!isRecord(value) || typeof value.id !== 'number') return undefined;
  return {
    id: value.id,
    login: typeof value.login === 'string' ? value.login : `user ${value.id}`,
  };
}

/** How often a push that is not shown yet is looked for again. */
interface Polls {
  readonly sleep: (ms: number) => Promise<void>;
  readonly tries: number;
  readonly pollMs: number;
}

export interface Trust {
  /** Reads who is trusted; before it nobody is. */
  readonly prepare: () => Promise<void>;
  /** Stops unless PR `number` is by someone whose work may land, on Forgejo also when its merge is scheduled. */
  readonly refuseAuthor: (number: number) => Promise<void>;
  /** Stops unless such a person pushed the head, on Forgejo also when the PR's merge is scheduled. */
  readonly refusePusher: (push: Push) => Promise<void>;
}

interface Push {
  readonly number: number;
  readonly branch: string;
  readonly head: string;
}
