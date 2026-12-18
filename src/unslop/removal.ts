/**
 * The deletion rule of docs/plan/self-improvement.md (section 10) as code, and the model
 * comparison of `loopfactory unslop --model`. Pure: it reads counts and
 * records that the caller gathered, and returns lines of names and numbers.
 *
 * A skill, agent or CLI verb (`verb:<name>`) is a removal candidate when
 * - the latest ablation of a case tagged with it, on the pinned model,
 *   passes every run without the plugin, with a delta of 0 or less, or
 * - it had no use in the window, while the repos had sessions on at least
 *   `MIN_SESSION_DAYS` days of it and the item shipped before the window.
 * Only an ablation of at least `MIN_RUNS` runs per arm, none rejected,
 * counts, and only for skills, agents and lessons; a tag of a skill or agent
 * that no longer exists is left out.
 * A case that protects no skill or agent but a lesson (the rule in
 * `AGENTS.md` it led to) is listed by its lesson tag. Whatever a case tagged
 * `insurance` protects never is a candidate; it is listed as insurance.
 */
import { HISTORY_FILE } from '../eval/records.ts';
import type { EvalRecord, RunResult } from '../eval/records.ts';

const MIN_SESSION_DAYS = 10;
const MIN_RUNS = 3;

export function removal(input: RemovalInput): RemovalReport {
  const insured = new Set(
    input.cases
      .filter((entry) => entry.tags.includes('insurance'))
      .flatMap((entry) => [
        ...protects(entry),
        ...entry.tags.filter((tag) => tag.startsWith('verb:')),
      ]),
  );
  const present = new Set(input.items.map((item) => item.target));
  const reasons = new Map<string, string[]>();
  const add = (target: string, reason: string): void => {
    if (!insured.has(target))
      reasons.set(target, [...(reasons.get(target) ?? []), reason]);
  };
  for (const entry of input.cases) {
    const latest = latestAblation(input.history, entry.name, input.model);
    if (latest === undefined) continue;
    const { record, line } = latest;
    const without = record.without ?? [];
    if (
      [...record.runs, ...without].some((run) => run.rejected !== undefined) ||
      record.runs.length < MIN_RUNS ||
      without.length < MIN_RUNS ||
      record.delta === undefined ||
      record.delta > 0 ||
      !allPass(without)
    )
      continue;
    for (const target of protects(entry).filter(
      (tag) => tag.startsWith('lesson:') || present.has(tag),
    ))
      add(
        target,
        `ablation of ${entry.name}: with ${passed(record.runs)}, without ${passed(without)}, delta ${round(record.delta)} (${HISTORY_FILE}:${line})`,
      );
  }
  const windowStart = input.windowStart;
  for (const item of input.items) {
    const uses = input.uses.get(item.target) ?? 0;
    const shippedBefore =
      item.shipped !== undefined && item.shipped < windowStart;
    if (uses === 0 && input.sessionDays >= MIN_SESSION_DAYS && shippedBefore)
      add(
        item.target,
        `0 uses since ${windowStart}, sessions on ${input.sessionDays} days, shipped ${item.shipped ?? ''}`,
      );
  }
  return {
    candidates: [...reasons]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([target, why]) => `- ${target}: ${why.join('; ')}`),
    insurance: [...insured]
      .toSorted()
      .map(
        (target) =>
          `- ${target}: insurance, ${input.uses.get(target) ?? 0} uses`,
      ),
  };
}

/**
 * One line per case with an ablation on both models: with and without, old
 * against new. A case whose `without` arm passes every run on the new model
 * is marked: the model does it unaided, so what the case protects is a
 * removal candidate.
 */
export function modelComparison(
  history: readonly NumberedRecord[],
  oldModel: string,
  newModel: string,
): string[] {
  const cases = [
    ...new Set(history.map(({ record }) => record.case)),
  ].toSorted();
  const lines: string[] = [];
  for (const name of cases) {
    const before = latestAblation(history, name, oldModel);
    const after = latestAblation(history, name, newModel);
    if (after === undefined) continue;
    const arms = (found: NumberedRecord | undefined): string =>
      found === undefined
        ? 'not run'
        : `with ${passed(found.record.runs)}, without ${passed(found.record.without ?? [])}`;
    const unaided = allPass(after.record.without ?? []);
    lines.push(
      `- ${name}: ${oldModel} ${arms(before)} | ${newModel} ${arms(after)} (${HISTORY_FILE}:${after.line})${unaided ? ' -> passes unaided' : ''}`,
    );
  }
  return lines.length === 0 ? ['  (no ablation on this model yet)'] : lines;
}

/**
 * The skill and agent tags of a case, or its lesson tags when it has neither.
 * Its `verb:` tags only insure: an ablation turns off the plugin, not the CLI.
 */
function protects(entry: CaseTags): string[] {
  const targets = entry.tags.filter(
    (tag) => tag.startsWith('skill:') || tag.startsWith('agent:'),
  );
  return targets.length > 0
    ? targets
    : entry.tags.filter((tag) => tag.startsWith('lesson:'));
}

function latestAblation(
  history: readonly NumberedRecord[],
  name: string,
  model: string,
): NumberedRecord | undefined {
  return history.findLast(
    ({ record }) =>
      record.phase === 'ablation' &&
      record.case === name &&
      record.model === model,
  );
}

function passed(runs: readonly RunResult[]): string {
  return `${runs.filter((run) => run.pass).length}/${runs.length}`;
}

function allPass(runs: readonly RunResult[]): boolean {
  return (
    runs.length > 0 &&
    runs.every((run) => run.pass && run.rejected === undefined)
  );
}

function round(value: number): string {
  return String(Math.round(value * 100) / 100);
}

export interface RemovalInput {
  /** The plugin's skills, agents and CLI verbs, with the day each was first committed. */
  readonly items: readonly { target: string; shipped: string | undefined }[];
  /** Uses per target in the window. */
  readonly uses: ReadonlyMap<string, number>;
  /** The most days of the window with a session in one repo. */
  readonly sessionDays: number;
  /** The first day of the window (`YYYY-MM-DD`). */
  readonly windowStart: string;
  readonly cases: readonly CaseTags[];
  readonly history: readonly NumberedRecord[];
  /** The pinned model. */
  readonly model: string;
}

export interface RemovalReport {
  readonly candidates: string[];
  readonly insurance: string[];
}

/** A history record with its line number in the file. */
export interface NumberedRecord {
  readonly record: EvalRecord;
  readonly line: number;
}

interface CaseTags {
  readonly name: string;
  readonly tags: readonly string[];
}
