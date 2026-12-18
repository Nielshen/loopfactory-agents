/**
 * Narrowing (docs/plan/evals.md, section 9.1): two kinds of prompt-text
 * change that reproduce no failure, so they need no red record.
 *
 * - `same-behaviour`: the body is byte-identical, and the old frontmatter,
 *   read the way Claude Code reads it (`../frontmatter.ts`, which repairs
 *   an unquoted value by quoting it), parses to the same object as the new
 *   one. Quoting a value Claude Code had to repair is this kind.
 * - `owner-invoked`: one line `disable-model-invocation: true` added to the
 *   frontmatter, every other byte identical, and the new frontmatter, which
 *   must parse as written, is the old object plus that key.
 *
 * Either is covered when the pull request body names the skill or agent in
 * a whole line `Narrowing: skill:<name>` (several: comma-separated; not in
 * fenced code or an HTML comment) and every case tagged with it has green
 * records on the new text, on its current case, that each pass at least as
 * many runs as the last record of the base text on that same case (a green
 * one, or a red one by its runs with the plugin), with the same number of
 * runs, on the pinned model, none rejected. Every other change keeps the red and green records
 * of `prompt-tdd`.
 */
import { DEFAULT_MODEL } from '../eval/config.ts';
import type { EvalRecord } from '../eval/records.ts';
import { readFrontmatter } from '../frontmatter.ts';
import { commentRanges } from '../handoff/body-check.ts';
import { fencedRanges, inRanges } from '../handoff/sections.ts';

const NAMED = /^Narrowing:[ \t]*(\S.*)$/gm;
const OWNER_INVOKED_LINE = 'disable-model-invocation: true';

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
 * Why a changed file of a skill or agent is neither narrowing kind,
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
  if (ownerInvoked(before, after) || sameBehaviour(before, after))
    return undefined;
  return `${path}: neither same-behaviour (body byte-identical, frontmatter the same object once repaired) nor owner-invoked (only "${OWNER_INVOKED_LINE}" added)`;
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
  const counted = records.filter(
    (record) =>
      record.case === name &&
      record.case_hash === hashes.caseHash &&
      record.model === DEFAULT_MODEL &&
      record.runs.every((run) => run.rejected === undefined),
  );
  const before = counted.findLast(
    (record) =>
      record.text_hash === hashes.base &&
      (record.phase === 'green' || record.phase === 'red'),
  );
  if (before === undefined)
    return `${name}: no record on the base text and the current case to compare with (eval red runs it)`;
  const after = counted.filter(
    (record) => record.phase === 'green' && record.text_hash === hashes.head,
  );
  if (after.length === 0)
    return `${name}: green record on the new text missing`;
  const floor = passes(before);
  for (const record of after) {
    if (record.runs.length !== before.runs.length)
      return `${name}: a green record on the new text has ${record.runs.length} runs, the last one on the base text ${before.runs.length}`;
    if (passes(record) < floor)
      return `${name}: a green record on the new text passed ${passes(record)} of ${record.runs.length}, the last one on the base text ${floor} of ${before.runs.length}`;
  }
  return undefined;
}

function passes(record: EvalRecord): number {
  return record.runs.filter((run) => run.pass).length;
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

/** One frontmatter line `disable-model-invocation: true` added, nothing else. */
function ownerInvoked(before: string, after: string): boolean {
  const now = readFrontmatter(after);
  const old = readFrontmatter(before).meta;
  if (now.yaml === undefined || now.meta === undefined) return false;
  if (now.error !== undefined || old === undefined) return false;
  if (old['disable-model-invocation'] !== undefined) return false;
  const expected = { ...old, 'disable-model-invocation': true };
  if (!Bun.deepEquals(now.meta, expected, true)) return false;
  const line = `${OWNER_INVOKED_LINE}\n`;
  const end = after.length - now.body.length;
  for (
    let at = after.indexOf(line);
    at !== -1 && at < end;
    at = after.indexOf(line, at + 1)
  )
    if (
      after[at - 1] === '\n' &&
      after.slice(0, at) + after.slice(at + line.length) === before
    )
      return true;
  return false;
}

export interface NarrowingHashes {
  /** The skill's or agent's text at the base. */
  readonly base: string;
  /** Its text now. */
  readonly head: string;
  /** The case as it is now. */
  readonly caseHash: string;
}
