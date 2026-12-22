/**
 * Which code host runs a CI job, read from the variables its runner sets,
 * never by asking a server.
 *
 * Forgejo's runner sets every `GITHUB_*` variable again as `FORGEJO_*`, both
 * with the same value, so `GITHUB_ACTIONS` alone says nothing: Forgejo is
 * asked first. The two differ in what a pull request run checks out: GitHub
 * a merge commit of the pull request into its base, Forgejo the head of the
 * pull request (docs/specs/forgejo.md).
 */

/** The runs whose checkout on GitHub is a merge commit into the base: a pull request, and a merge queue's group. */
const MERGED_EVENTS = ['pull_request', 'merge_group'];

/** Whether the job checks a pull request (or a merge queue's group). */
export function isPullRequestRun(env: Env): boolean {
  if (ciHost(env) === 'forgejo') return forgejoBaseBranch(env) !== undefined;
  return (
    ciHost(env) === 'github' &&
    MERGED_EVENTS.includes(env.GITHUB_EVENT_NAME ?? '')
  );
}

/**
 * The target branch of the pull request a Forgejo job checks; undefined on
 * GitHub and outside a pull request. The event name does not decide: in a
 * called workflow Forgejo sets it to `workflow_call`, and keeps the branch.
 */
export function forgejoBaseBranch(env: Env): string | undefined {
  const branch = ciHost(env) === 'forgejo' ? env.GITHUB_BASE_REF : undefined;
  return branch === '' ? undefined : branch;
}

/**
 * The host whose Actions run this job; undefined outside CI. On github.com
 * the runner always sets `GITHUB_SERVER_URL`, so there a stray
 * `FORGEJO_ACTIONS` (a file of the pull request may hold one) is not believed.
 */
export function ciHost(env: Env): 'forgejo' | 'github' | undefined {
  if (
    env.FORGEJO_ACTIONS === 'true' &&
    env.GITHUB_SERVER_URL !== 'https://github.com'
  )
    return 'forgejo';
  return env.GITHUB_ACTIONS === 'true' ? 'github' : undefined;
}

type Env = Readonly<Record<string, string | undefined>>;
