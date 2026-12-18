/**
 * Narrowing (docs/plan/evals.md, section 9.1): one kind of prompt-text
 * change reproduces no failure, so it needs no red record.
 *
 * `same-behaviour`: the body is byte-identical, and the old frontmatter,
 * read the way Claude Code reads it (`../frontmatter.ts`, which repairs an
 * unquoted value by quoting it), parses to the same object as the new one,
 * which must parse as written. Quoting a value Claude Code had to repair is
 * this kind.
 *
 * It is covered when the pull request body names the skill or agent in a
 * whole line `Narrowing: skill:<name>` (several: comma-separated; not in
 * fenced code or an HTML comment), no case tagged with it changed in the
 * pull request, and every such case has a green record on the new text:
 * 3 runs, all passed, on the pinned model. No record of the old text sets a
 * bar, and any weaker record of the new text, or one with a rejected run,
 * blocks, as in `prompt-tdd`: a flaky case is sharpened. Every other change
 * keeps the red and green records of `prompt-tdd`.
 */
import { DEFAULT_MODEL } from '../eval/config.ts';
import { greenVerdict } from '../eval/records.ts';
import type { EvalRecord } from '../eval/records.ts';
import { readFrontmatter } from '../frontmatter.ts';
import { commentRanges } from '../handoff/body-check.ts';
import { fencedRanges, inRanges } from '../handoff/sections.ts';

const RUNS = 3;
const NAMED = /^Narrowing:[ \t]*(\S.*)$/gm;

/** The targets the body names in `Narrowing:` lines. */
export function namedNarrowings(body: string): Set<string> {
  const named = new Set<string>();
  const skipped = [...fencedRanges(body), ...commentRanges(body)];
  for (const match of body.matchAll(NAMED)) {
    if (inRanges(match.index, skipped)) continue;
    for (const target of (match[1] ?? '').split(','))
      if (target.trim() !== '') named.add(target.trim());
  }
  return named;
}

/**
 * Why a changed file of a skill or agent is no same-behaviour change,
 * `undefined` when it is one. `before` and `after` are `undefined` where
 * the file does not exist.
 */
export function notNarrowing(
  path: string,
  before: string | undefined,
  after: string | undefined,
): string | undefined {
  if (before === undefined || after === undefined)
    return `${path}: adds or deletes a file`;
  if (sameBehaviour(before, after)) return undefined;
  return `${path}: not same-behaviour (body byte-identical, frontmatter the same object once repaired)`;
}

/**
 * Why the records of one case do not cover a narrowing, `undefined` when
 * they do.
 */
export function narrowingRecordProblem(
  records: readonly EvalRecord[],
  name: string,
  hashes: NarrowingHashes,
): string | undefined {
  const own = records.filter(
    (record) =>
      record.case === name &&
      record.phase === 'green' &&
      record.text_hash === hashes.head &&
      record.case_hash === hashes.caseHash &&
      record.model === DEFAULT_MODEL,
  );
  if (own.length === 0) return `${name}: green record on the new text missing`;
  for (const record of own) {
    if (record.runs.some((run) => run.rejected !== undefined))
      return `${name}: a green record on the new text has a rejected run`;
    if (record.runs.length !== RUNS)
      return `${name}: a green record on the new text has ${record.runs.length} runs, needs ${RUNS}`;
    if (greenVerdict(record.runs) !== 'green')
      return `${name}: a green record on the new text passed ${record.runs.filter((run) => run.pass).length} of ${record.runs.length}; sharpen the case instead of running again`;
  }
  return undefined;
}

function sameBehaviour(before: string, after: string): boolean {
  const old = readFrontmatter(before);
  const now = readFrontmatter(after);
  return (
    old.body === now.body &&
    old.meta !== undefined &&
    now.meta !== undefined &&
    now.repaired === undefined &&
    Bun.deepEquals(old.meta, now.meta, true)
  );
}

export interface NarrowingHashes {
  /** The skill's or agent's text now. */
  readonly head: string;
  /** The case as it is now. */
  readonly caseHash: string;
}
