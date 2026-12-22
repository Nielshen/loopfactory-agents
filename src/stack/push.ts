/**
 * Pushes a branch for `stack open`. Git signs in on its own, since
 * `FORGEJO_TOKEN` goes to no child process, so a push that Forgejo refuses
 * over the login says how to set one up.
 */
import type { CodeHost } from '../host/code-host.ts';
import { git } from '../worktree.ts';
import type { Env } from '../worktree.ts';

/** What git says when it has no login, or one the server refuses. */
const NO_LOGIN =
  /could not read (?:Username|Password)|Authentication failed|Permission denied|terminal prompts disabled/i;

/** Pushes `branch` to `origin`; the reason as a string when that fails. */
export async function pushBranch(
  host: CodeHost['name'],
  branch: string,
  cwd: string,
  env: Env,
): Promise<string | undefined> {
  const pushed = await git(
    ['push', '--set-upstream', 'origin', branch],
    cwd,
    env,
  );
  if (pushed.code === 0) return undefined;
  const last = pushed.stderr.trim().split('\n').at(-1) ?? '';
  return `git push: ${last}${loginHint(host, pushed.stderr)}`;
}

/** A line for a failed git command; empty on GitHub, and when it did not fail over the login. */
export function loginHint(host: CodeHost['name'], stderr: string): string {
  if (host !== 'Forgejo' || !NO_LOGIN.test(stderr)) return '';
  return '\ngit signs in on its own, not with FORGEJO_TOKEN: give origin an SSH address and add your key to Forgejo, or set a credential helper for its https address (git help credentials)';
}
