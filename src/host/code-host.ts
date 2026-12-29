/**
 * What the verbs know of the server that holds the pull requests
 * (docs/specs/forgejo.md). `github.ts` implements it with `gh`, `forgejo.ts`
 * over REST.
 */

/** The calls around the description of a PR, which every host has. */
export interface DescriptionHost extends Pick<
  CodeHost,
  'currentTitle' | 'pullRequestsForCommit' | 'editPullRequest' | 'discussion'
> {
  readonly pullRequest: <F extends keyof Description>(
    ref: number | string | undefined,
    fields: readonly F[],
    only?: 'open',
  ) => Promise<Pick<Description, F> | undefined>;
  readonly pullRequestsOnto: <F extends keyof Description>(
    branch: string,
    fields: readonly F[],
  ) => Promise<Pick<Description, F>[]>;
}

/** A host by its name: who may land work is asked in another way on each. */
export type Host = GithubHost | ForgejoHost;

export interface GithubHost extends CodeHost {
  readonly name: 'GitHub';
}

export interface ForgejoHost extends CodeHost {
  readonly name: 'Forgejo';
  readonly landing: () => Promise<Landing>;
  readonly authorOf: (number: number) => Promise<User>;
  /** Who made `head` the head of `branch`; empty while no push is shown. */
  readonly pushersOf: (
    branch: string,
    head: string,
  ) => Promise<readonly User[]>;
  /**
   * Cancels the merge of a PR that somebody scheduled for when its checks
   * pass; false when there is none. Throws when the token may not.
   */
  readonly cancelScheduledMerge: (number: number) => Promise<boolean>;
}

/** What decides on Forgejo whose work may land in a repo. */
export interface Landing {
  readonly isPrivate: boolean;
  /** Forgejo Actions are on in the repo. */
  readonly hasActions: boolean;
  /** Why an account's work may not land, after "who"; undefined when it may. */
  readonly refusal: (user: User) => string | undefined;
}

/** An account; the login is only for messages, since it can be renamed. */
export interface User {
  readonly id: number;
  readonly login: string;
}

export interface CodeHost {
  readonly name: 'GitHub' | 'Forgejo';
  /**
   * The PR of a number, the newest of a head branch, or without `ref` the one
   * of the checked-out branch; undefined when there is none. With `only`, a
   * host need not look for a branch's PR that is no longer open.
   */
  readonly pullRequest: <F extends Field>(
    ref: number | string | undefined,
    fields: readonly F[],
    only?: 'open',
  ) => Promise<Pick<PullRequest, F> | undefined>;
  /** The title of the checked-out branch's PR; undefined when it cannot be read. */
  readonly currentTitle: () => Promise<string | undefined>;
  /** The URL of the open PR whose head is `branch`; undefined when there is none. */
  readonly openUrlOf: (branch: string) => Promise<string | undefined>;
  /** The PRs whose head is `branch`, in any state. */
  readonly pullRequestsOf: <F extends Field>(
    branch: string,
    fields: readonly F[],
  ) => Promise<Pick<PullRequest, F>[]>;
  /** The open PRs whose base is `branch`: those stacked on it. */
  readonly pullRequestsOnto: <F extends Field>(
    branch: string,
    fields: readonly F[],
  ) => Promise<Pick<PullRequest, F>[]>;
  /** The PRs the host knows for a commit; empty for a local-only commit. */
  readonly pullRequestsForCommit: (sha: string) => Promise<number[]>;
  /** Opens a PR and returns its URL. */
  readonly openPullRequest: (pr: NewPullRequest) => Promise<string>;
  /** Takes the draft mark off a PR. */
  readonly markReady: (number: number) => Promise<void>;
  readonly editPullRequest: (
    number: number,
    change:
      | { readonly body: string; readonly title?: string }
      | { readonly base: string },
  ) => Promise<void>;
  /**
   * Squash-merges PR `number` if its head is still `head`; throws when the
   * host refuses. After `timed out` it may have merged all the same.
   */
  readonly mergePullRequest: (
    number: number,
    head: string,
    timeoutMs: number,
  ) => Promise<'accepted' | 'timed out'>;
  readonly deleteBranch: (branch: string) => Promise<void>;
  readonly defaultBranch: () => Promise<string>;
  /** Where to read what people wrote on a PR: a command or an address. */
  readonly discussion: (
    pr: Pick<PullRequest, 'number' | 'url'>,
  ) => Promise<string>;
}

/** A call the host refused, or answered with nonsense. */
export class HostError extends Error {
  /** The call as the user could repeat it, such as `gh pr view 3`. */
  readonly command: string;
  /** What the host said. */
  readonly detail: string;

  constructor(command: string, detail: string) {
    super(`${command}: ${detail}`);
    this.command = command;
    this.detail = detail;
  }

  /** Whether `gh` failed, not the choice of the host or another one. */
  get isOfGh(): boolean {
    return this.command.startsWith('gh ');
  }
}

/** What the verbs around the description of a PR read of it. */
export const DESCRIPTION = [
  'number',
  'url',
  'state',
  'body',
  'title',
  'baseRefName',
  'headRefName',
] as const satisfies readonly Field[];

export type Description = Pick<PullRequest, (typeof DESCRIPTION)[number]>;

/** A field a caller asks for; it can read no other. */
export type Field = keyof PullRequest;

/** A pull request, in GitHub's words. */
export interface PullRequest {
  readonly number: number;
  readonly url: string;
  /** `OPEN`, `MERGED` or `CLOSED`. */
  readonly state: string;
  readonly title: string;
  readonly body: string;
  readonly isDraft: boolean;
  /** The head branch lives in a fork. */
  readonly isCrossRepository: boolean;
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly headRefOid: string;
  readonly mergeable: string;
  /** CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, UNKNOWN… */
  readonly mergeStateStatus: string;
  /** The squash commit of a merged PR. */
  readonly mergeCommit: string | undefined;
  readonly checks: Checks;
  /** How many checks and statuses of the head ran; a skipped one did not. */
  readonly checkCount: number;
}

export type Checks = 'success' | 'pending' | 'failure';

export interface NewPullRequest {
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
  readonly isDraft: boolean;
}
