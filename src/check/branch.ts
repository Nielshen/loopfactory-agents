/**
 * Branch rule: work happens on a feature branch, never on `main` or `master`,
 * and the branch name starts with a Conventional Commit type
 * (`feat/<issue>-<slug>`, `fix/…`). Renovate's branches pass too. A
 * worktree made by `loopfactory worktree add` is pinned to its branch
 * (`loopfactory-pin` in its own git folder) and must stay on it.
 */
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { exec, passed } from './shared.ts';
import type { RuleResult } from './shared.ts';

const RULE = 'branch';
const PIN_FILE = 'loopfactory-pin';
const PROTECTED = new Set(['main', 'master']);
const BRANCH_PATTERN =
  /^(?:(?:build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)\/[a-z0-9][a-z0-9._/-]*|renovate\/.+)$/;

export function checkBranch(
  name: string | undefined,
  pin?: string,
): RuleResult {
  if (pin !== undefined && name !== pin) {
    const message = `this worktree is pinned to ${pin} but is on ${name ?? 'a detached HEAD'} (loopfactory worktree)`;
    return { rule: RULE, findings: [{ message }], notices: [] };
  }
  if (name === undefined)
    return passed(RULE, [
      'no branch (detached HEAD or not a pull request): skipped',
    ]);
  if (PROTECTED.has(name)) {
    return {
      rule: RULE,
      findings: [{ message: `on ${name}: work on a feature branch` }],
      notices: [],
    };
  }
  if (!BRANCH_PATTERN.test(name)) {
    const message = `branch "${name}" does not start with a Conventional Commit type, e.g. feat/12-short-name`;
    return { rule: RULE, findings: [{ message }], notices: [] };
  }
  return passed(RULE);
}

/** The pull request's head branch in CI, the checked-out branch locally. */
export async function branchName(
  root: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  if (env.GITHUB_EVENT_NAME !== undefined) {
    const head = env.GITHUB_HEAD_REF;
    return head === undefined || head === '' ? undefined : head;
  }
  const current = await exec(['git', 'branch', '--show-current'], {
    cwd: root,
  });
  const name = current.stdout.trim();
  return current.code === 0 && name !== '' ? name : undefined;
}

/** The branch the worktree at `cwd` is pinned to; undefined without a pin. */
export async function pinnedBranch(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  const file = await pinFile(cwd, env);
  if (file === undefined) return undefined;
  const pin = await readFile(file, 'utf8').catch(() => undefined);
  const branch = pin?.trim();
  return branch === undefined || branch === '' ? undefined : branch;
}

/** The pin file in the git folder of the worktree at `cwd`. */
export async function pinFile(
  cwd: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  const result = await exec(
    ['git', 'rev-parse', '--path-format=absolute', '--git-dir'],
    { cwd, env },
  );
  const dir = result.stdout.trim();
  return result.code === 0 && isAbsolute(dir) ? join(dir, PIN_FILE) : undefined;
}
