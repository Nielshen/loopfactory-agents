/**
 * Red records (docs/plan/tdd-loop.md, section 7, step 2): one JSON line per `loopfactory red` run in
 * `docs/specs/<slug>.red.jsonl`, next to the spec and its plan. A record ties
 * the result to the exact test files it ran on (their git blob ids), so the
 * fixed-tests rule in `check` can tell which commit changed a test after its
 * red run, and the PR can quote the failures.
 */
import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isRecord } from '../check/shared.ts';
import type { FileResult, Outcome, TestResult, Verdict } from './classify.ts';

export const SPECS_DIR = 'docs/specs';
export const RED_SUFFIX = '.red.jsonl';

export async function appendRedRecord(
  root: string,
  slug: string,
  record: RedRecord,
): Promise<string> {
  const path = redFile(slug);
  await mkdir(dirname(join(root, path)), { recursive: true });
  await appendFile(join(root, path), `${JSON.stringify(record)}\n`);
  return path;
}

export function redFile(slug: string): string {
  return `${SPECS_DIR}/${slug}${RED_SUFFIX}`;
}

/** Every record of a red file's text; a malformed line throws with its number. */
export function parseRedRecords(path: string, text: string): RedRecord[] {
  const records: RedRecord[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`${path}:${index + 1}: not JSON`);
    }
    if (!isRedRecord(parsed))
      throw new Error(`${path}:${index + 1}: not a red record`);
    records.push(parsed);
  }
  return records;
}

/** The record as a Markdown block for the PR body: verdict, then one row per test. */
export function formatForPr(record: RedRecord): string {
  const lines = [
    `**Red run of ${record.task}** (${record.runner}, commit ${record.commit.slice(0, 7) || 'none'}): ${record.verdict}`,
    '',
    '| Test | Outcome | Failure |',
    '| --- | --- | --- |',
  ];
  for (const test of record.tests)
    lines.push(
      `| ${cell(`${test.file}: ${test.name}`)} | ${test.outcome} | ${cell(firstLines(test.message))} |`,
    );
  for (const file of record.files)
    if (
      file.verdict === 'rejected' &&
      !record.tests.some(
        (test) => test.file === file.path && test.outcome === file.reason,
      )
    )
      lines.push(
        `| ${cell(file.path)} | ${file.reason ?? 'rejected'} | ${cell(firstLines(file.message ?? ''))} |`,
      );
  return lines.join('\n');
}

/** The record of one run: the files with their blob ids and the classified result. */
export function toRecord(
  run: { task: string; commit: string; runner: string },
  result: {
    verdict: Verdict;
    files: readonly FileResult[];
    tests: readonly TestResult[];
  },
  blobs: ReadonlyMap<string, string>,
  support: ReadonlyMap<string, readonly string[]>,
): RedRecord {
  return {
    task: run.task,
    commit: run.commit,
    runner: run.runner,
    verdict: result.verdict,
    files: result.files.map((file) => ({
      path: file.file,
      blob: blobs.get(file.file) ?? '',
      verdict: file.verdict,
      support: (support.get(file.file) ?? []).map((path) => ({
        path,
        blob: blobs.get(path) ?? '',
      })),
      ...(file.reason === undefined ? {} : { reason: file.reason }),
      ...(file.message === undefined ? {} : { message: file.message }),
    })),
    tests: result.tests.map((test) => ({ ...test })),
  };
}

function cell(text: string): string {
  return text.replaceAll('|', String.raw`\|`).replaceAll('\n', ' ');
}

/** The first two non-empty lines, enough to show why a test failed. */
function firstLines(text: string): string {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(0, 2)
    .join(' ');
}

function isRedRecord(value: unknown): value is RedRecord {
  return (
    isRecord(value) &&
    typeof value.task === 'string' &&
    typeof value.commit === 'string' &&
    typeof value.runner === 'string' &&
    isVerdict(value.verdict) &&
    Array.isArray(value.files) &&
    value.files.every(isRedFile) &&
    Array.isArray(value.tests) &&
    value.tests.every(isRedTest)
  );
}

function isRedFile(value: unknown): value is RedFileRecord {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    typeof value.blob === 'string' &&
    isVerdict(value.verdict) &&
    Array.isArray(value.support) &&
    value.support.every(isBound) &&
    (value.reason === undefined || typeof value.reason === 'string') &&
    (value.message === undefined || typeof value.message === 'string')
  );
}

function isBound(value: unknown): value is BoundFile {
  return (
    isRecord(value) &&
    typeof value.path === 'string' &&
    typeof value.blob === 'string'
  );
}

function isRedTest(value: unknown): value is TestResult {
  return (
    isRecord(value) &&
    typeof value.file === 'string' &&
    typeof value.name === 'string' &&
    typeof value.outcome === 'string' &&
    OUTCOMES.includes(value.outcome) &&
    typeof value.message === 'string'
  );
}

function isVerdict(value: unknown): value is Verdict {
  return value === 'red' || value === 'rejected';
}

const OUTCOMES: readonly string[] = [
  'assertion',
  'passed',
  'skipped',
  'timeout',
  'error',
] satisfies Outcome[];

/** One line of `docs/specs/<slug>.red.jsonl`. */
export interface RedRecord {
  /** The plan task, `T1`, `T2`, … */
  readonly task: string;
  /** HEAD when red ran; the test files themselves are pinned by `files[].blob`. */
  readonly commit: string;
  /** The test runner and its version, `bun 1.4.5`. */
  readonly runner: string;
  readonly verdict: Verdict;
  readonly files: readonly RedFileRecord[];
  readonly tests: readonly TestResult[];
}

export interface RedFileRecord {
  readonly path: string;
  /** `git hash-object` of the file as red ran it. */
  readonly blob: string;
  readonly verdict: Verdict;
  /** Snapshot and support files bound with the test (`src/red/support.ts`). */
  readonly support: readonly BoundFile[];
  readonly reason?: string;
  readonly message?: string;
}

export interface BoundFile {
  readonly path: string;
  /** `git hash-object` as red ran it; `''` when the file did not exist. */
  readonly blob: string;
}
