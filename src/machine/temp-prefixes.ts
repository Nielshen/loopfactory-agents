/**
 * The temp-dir prefixes the harness itself creates in the OS temp dir, the
 * only names `loopfactory machine --leftovers --clean` may remove there
 * (ADR 0015). Every test uses `lf-test-`; the rest are the CLI's own
 * scratch folders, and the aside name of a removal that stopped halfway.
 * `loopfactory-review-` is not here on purpose: review-
 * external leaves its report there for a person. A test in
 * `./leftovers.test.ts` checks every `mkdtemp` of the repo against this list.
 */
const TEST_TEMP_PREFIX = 'lf-test-';
/** A leftover is renamed to this before its last check and its removal. */
export const TRASH_PREFIX = '.lf-trash-';

export const HARNESS_TEMP_PREFIXES: readonly string[] = [
  TEST_TEMP_PREFIX,
  'lf-step-down-',
  'loopfactory-check-',
  'loopfactory-eval-',
  'loopfactory-exec-',
  'loopfactory-hidden-',
  'loopfactory-pr-body-',
  'loopfactory-red-',
  TRASH_PREFIX,
];

/** A test helper's temp-dir prefix: `lf-test-` before the caller's name. */
export function testPrefix(prefix: string): string {
  return `${TEST_TEMP_PREFIX}${prefix.replace(/^lf-(?:test-)?/, '')}`;
}
