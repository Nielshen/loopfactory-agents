import { describe, expect, test } from 'bun:test';
import { branchName, checkBranch } from './branch.ts';

describe('checkBranch', () => {
  test('passes a feature branch with a type prefix', () => {
    expect(checkBranch('feat/12-short-name').findings).toEqual([]);
    expect(checkBranch('fix/login').findings).toEqual([]);
    expect(checkBranch('renovate/oxlint-1.x').findings).toEqual([]);
  });

  test('fails on main and master', () => {
    expect(checkBranch('main').findings).toHaveLength(1);
    expect(checkBranch('master').findings).toHaveLength(1);
  });

  test('fails a branch without a Conventional Commit type prefix', () => {
    expect(checkBranch('my-work').findings).toHaveLength(1);
    expect(checkBranch('feature/x').findings).toHaveLength(1);
    expect(checkBranch('feat/').findings).toHaveLength(1);
  });

  test('fails a pinned worktree that left its pin', () => {
    expect(checkBranch('feat/a', 'feat/a').findings).toEqual([]);
    expect(checkBranch('feat/b', 'feat/a').findings).toEqual([
      {
        message:
          'this worktree is pinned to feat/a but is on feat/b (loopfactory worktree)',
      },
    ]);
    expect(checkBranch(undefined, 'feat/a').findings).toHaveLength(1);
  });

  test('skips with a notice when there is no branch', () => {
    const result = checkBranch(undefined);
    expect(result.findings).toEqual([]);
    expect(result.notices).toHaveLength(1);
  });
});

describe('branchName', () => {
  test('takes the pull request head in CI', async () => {
    const env = {
      GITHUB_EVENT_NAME: 'pull_request',
      GITHUB_HEAD_REF: 'feat/x',
    };
    expect(await branchName('.', env)).toBe('feat/x');
  });

  test('has no branch for a CI run outside a pull request', async () => {
    expect(
      await branchName('.', { GITHUB_EVENT_NAME: 'push' }),
    ).toBeUndefined();
  });
});
