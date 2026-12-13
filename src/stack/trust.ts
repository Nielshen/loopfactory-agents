/**
 * Who `stack merge` lands work for (docs/plan/security.md, section 14.1): the
 * repo owner and the user IDs of `trustedAccounts` in `harness.config.ts`.
 * Trust goes by numeric user ID, never by login, which can be renamed and
 * taken over. A PR by anyone else, or whose head commit someone else pushed,
 * is refused: the owner merges a foreign PR himself, after approving it in
 * `trust-gate`. GitHub does not say who pushed a commit on the PR; the
 * repository activity of its branch does (`GET /repos/{owner}/{repo}/activity`).
 */
import { isRecord } from '../check/shared.ts';
import { run as runGh } from '../handoff/gh.ts';
import type { Gh } from '../handoff/gh.ts';
import { StackStop } from './merge-git.ts';

/** The activities that put a commit at a branch's head. */
const PUSHES = new Set(['push', 'force_push', 'branch_creation']);

/** The repo owner's user ID and `extra`; `gh` fills in the repo. */
export async function trustedIds(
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
export async function refuseForeignAuthor(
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
export async function refuseForeignPusher(options: {
  readonly gh: Gh;
  readonly number: number;
  readonly branch: string;
  readonly head: string;
  readonly trusted: ReadonlySet<number>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly tries: number;
  readonly pollMs: number;
}): Promise<void> {
  const { gh, number, branch, head, trusted } = options;
  const ref = encodeURIComponent(`refs/heads/${branch}`);
  let pusher: User | undefined;
  for (let tried = 0; tried < options.tries && pusher === undefined;) {
    pusher = pusherIn(
      await apiJson(
        gh,
        `repos/{owner}/{repo}/activity?ref=${ref}&per_page=100`,
        `the activity of ${branch}`,
      ),
      head,
    );
    tried += 1;
    if (pusher === undefined && tried < options.tries)
      await options.sleep(options.pollMs);
  }
  if (pusher === undefined)
    throw new StackStop(
      `GitHub's activity of ${branch} does not say who pushed ${head.slice(0, 12)}, the head of #${number}; run again later`,
    );
  if (!trusted.has(pusher.id))
    throw new StackStop(
      `${pusher.login} pushed ${head.slice(0, 12)}, the head of #${number}, and is not the owner or a trusted account; stack merge never merges it`,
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

export interface User {
  readonly id: number;
  readonly login: string;
}
