/**
 * A pull request as `stack merge` reads it from `gh pr view --json`, and its
 * checks in one word.
 */
import { isRecord } from '../check/shared.ts';
import { StackStop } from './merge-git.ts';

const FAILED = new Set([
  'FAILURE',
  'ERROR',
  'CANCELLED',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'STALE',
]);

/** A PR as `gh pr view --json` describes it; throws on an invalid answer. */
export function parseView(json: string): PrView {
  const view: unknown = JSON.parse(json);
  if (!isRecord(view) || typeof view.number !== 'number')
    throw new StackStop('gh returned an invalid PR');
  const text = (value: unknown, key: string): string => {
    const field = isRecord(value) ? value[key] : undefined;
    return typeof field === 'string' ? field : '';
  };
  const squash = text(view.mergeCommit, 'oid');
  return {
    number: view.number,
    state: text(view, 'state'),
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
      ? view.statusCheckRollup.length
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

export interface PrView {
  readonly number: number;
  readonly state: string;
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
  readonly body: string;
  readonly checks: Checks;
  /** How many checks and statuses the head has. */
  readonly checkCount: number;
}

type Checks = 'success' | 'pending' | 'failure';
