/**
 * The run records in `evals/history.jsonl` (docs/plan/evals.md, sections 9.1 and 9.8) and
 * the verdicts the cycle reads from them. A record is evidence, not proof:
 * its hashes tie it to the exact text and case it ran against.
 *
 * Verdicts, on the runs of the arm the phase is about (`runs`):
 * - any run rejected (error, timeout, turn cap, no start): `rejected`;
 * - red phase: 2 or 3 of 3 fail `red`, 1 fails `weak`, none `counter-check`;
 * - green phase: all pass `green`, otherwise `not-green`;
 * - ablation: no verdict beyond the delta between the arms.
 */
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isRecord } from '../check/shared.ts';

export const HISTORY_FILE = 'evals/history.jsonl';

export function redVerdict(runs: readonly RunResult[]): Verdict {
  if (runs.some((run) => run.rejected !== undefined)) return 'rejected';
  const failed = runs.filter((run) => !run.pass).length;
  if (failed >= 2) return 'red';
  return failed === 1 ? 'weak' : 'counter-check';
}

export function greenVerdict(runs: readonly RunResult[]): Verdict {
  if (runs.some((run) => run.rejected !== undefined)) return 'rejected';
  return runs.length > 0 && runs.every((run) => run.pass)
    ? 'green'
    : 'not-green';
}

/** The pass rate of `with` minus that of `without`, from -1 to 1. */
export function delta(
  withRuns: readonly RunResult[],
  withoutRuns: readonly RunResult[],
): number {
  return passRate(withRuns) - passRate(withoutRuns);
}

/** Every record in the history file; a malformed line throws with its number. */
export async function readHistory(root: string): Promise<EvalRecord[]> {
  const file = Bun.file(join(root, HISTORY_FILE));
  if (!(await file.exists())) return [];
  return parseHistory(await file.text());
}

export function parseHistory(text: string): EvalRecord[] {
  const records: EvalRecord[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (line.trim() === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`${HISTORY_FILE}:${index + 1}: not JSON`);
    }
    if (!isEvalRecord(parsed))
      throw new Error(`${HISTORY_FILE}:${index + 1}: not an eval record`);
    records.push(parsed);
  }
  return records;
}

export async function appendRecord(
  root: string,
  record: EvalRecord,
): Promise<void> {
  await appendFile(join(root, HISTORY_FILE), `${JSON.stringify(record)}\n`);
}

function passRate(runs: readonly RunResult[]): number {
  return runs.length === 0
    ? 0
    : runs.filter((run) => run.pass).length / runs.length;
}

function isEvalRecord(value: unknown): value is EvalRecord {
  return (
    isRecord(value) &&
    ['red', 'green', 'ablation'].includes(String(value.phase)) &&
    typeof value.case === 'string' &&
    Array.isArray(value.targets) &&
    value.targets.every((target) => typeof target === 'string') &&
    typeof value.commit === 'string' &&
    (value.dirty === undefined || typeof value.dirty === 'boolean') &&
    typeof value.text_hash === 'string' &&
    typeof value.case_hash === 'string' &&
    (value.inputs_hash === undefined ||
      typeof value.inputs_hash === 'string') &&
    typeof value.model === 'string' &&
    typeof value.runner === 'string' &&
    typeof value.verdict === 'string' &&
    Array.isArray(value.runs) &&
    value.runs.every(isRunResult) &&
    (value.without === undefined ||
      (Array.isArray(value.without) && value.without.every(isRunResult))) &&
    (value.delta === undefined || typeof value.delta === 'number')
  );
}

function isRunResult(value: unknown): value is RunResult {
  return (
    isRecord(value) &&
    typeof value.pass === 'boolean' &&
    Array.isArray(value.failed) &&
    value.failed.every((name) => typeof name === 'string') &&
    (value.rejected === undefined || typeof value.rejected === 'string')
  );
}

/** One line of `evals/history.jsonl`. Field names follow the plan's example. */
export interface EvalRecord {
  readonly phase: Phase;
  readonly case: string;
  /** The `skill:` and `agent:` tags of the case; `text_hash` covers all of them. */
  readonly targets: readonly string[];
  /** The commit the text came from: the base for red, the head for green. */
  readonly commit: string;
  /** True when the case, the run's inputs, or for green and ablation the text, that ran differed from HEAD. */
  readonly dirty?: boolean;
  readonly text_hash: string;
  readonly case_hash: string;
  /** The hash of the run's inputs beside case and text at the HEAD it ran from, the `commit` of a green record (`src/eval/inputs.ts`); absent in older records. */
  readonly inputs_hash?: string;
  readonly model: string;
  readonly runner: string;
  readonly date: string;
  readonly verdict: Verdict;
  /** The runs of the arm the phase is about: the plugin loaded. */
  readonly runs: readonly RunResult[];
  /** The runs without the plugin, where that arm ran. */
  readonly without?: readonly RunResult[];
  readonly delta?: number;
}

export type Phase = 'red' | 'green' | 'ablation';

export type Verdict =
  | 'red'
  | 'weak'
  | 'counter-check'
  | 'green'
  | 'not-green'
  | 'rejected'
  | 'ablation';

export interface RunResult {
  readonly pass: boolean;
  /** Names of the checks that failed. */
  readonly failed: readonly string[];
  /** Why the run does not count (error, timeout, turn cap); absent when it counts. */
  readonly rejected?: string;
  readonly turns?: number;
  readonly tokens?: number;
  /** The runner's list-price estimate in USD; a subscription is not billed this way. */
  readonly cost_usd?: number;
}
