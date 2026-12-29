/**
 * A pull request as `gh pr view --json` and `gh pr list --json` describe it,
 * and its checks in one word.
 */
import { isRecord } from '../check/shared.ts';
import type { Checks, PullRequest } from './code-host.ts';

const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'CANCELLED',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'STALE',
]);

/** The PR in an answer of `gh`; a field it lacks is empty. Undefined when it is none. */
export function parsePullRequest(view: unknown): PullRequest | undefined {
  if (!isRecord(view) || typeof view.number !== 'number') return undefined;
  const text = (value: unknown, key: string): string => {
    const field = isRecord(value) ? value[key] : undefined;
    return typeof field === 'string' ? field : '';
  };
  const squash = text(view.mergeCommit, 'oid');
  return {
    number: view.number,
    url: text(view, 'url'),
    state: text(view, 'state'),
    title: text(view, 'title'),
    isDraft: view.isDraft === true,
    isCrossRepository: view.isCrossRepository === true,
    baseRefName: text(view, 'baseRefName'),
    headRefName: text(view, 'headRefName'),
    headRefOid: text(view, 'headRefOid'),
    mergeable: text(view, 'mergeable'),
    mergeStateStatus: text(view, 'mergeStateStatus'),
    mergeCommit: squash === '' ? undefined : squash,
    body: text(view, 'body'),
    checks: checksOf(view.statusCheckRollup),
    checkCount: Array.isArray(view.statusCheckRollup)
      ? view.statusCheckRollup.filter(
          (item) => text(item, 'conclusion') !== 'SKIPPED',
        ).length
      : 0,
  };
}

/**
 * The checks of a PR head in one word: `failure` when any check failed,
 * `pending` while any runs or waits, `success` otherwise (none counts).
 */
export function checksOf(rollup: unknown): Checks {
  const items = Array.isArray(rollup) ? rollup.filter(isRecord) : [];
  const word = (item: Record<string, unknown>, key: string): string => {
    const value = item[key];
    return typeof value === 'string' ? value.toUpperCase() : '';
  };
  if (
    items.some(
      (item) =>
        FAILED.has(word(item, 'conclusion')) || FAILED.has(word(item, 'state')),
    )
  )
    return 'failure';
  const pending = items.some((item) =>
    'status' in item
      ? word(item, 'status') !== 'COMPLETED'
      : ['PENDING', 'EXPECTED', ''].includes(word(item, 'state')),
  );
  return pending ? 'pending' : 'success';
}
