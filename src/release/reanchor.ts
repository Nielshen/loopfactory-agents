/**
 * `loopfactory release reanchor <old-clone> [--write]`: carries the eval
 * records over when a repo starts a fresh history from an earlier one (the
 * public successor repo, owner decision 2026-12-13). A record names the
 * commit it ran at, and `release verify` skips a record whose commit is not
 * in the clone, so after a fresh start no record counts.
 *
 * For every gating case it takes the record `release verify` would pick in
 * the old clone and moves it to HEAD here, only when every input of that
 * run is byte-identical at both commits:
 *
 * - the case folder and its targets' text: their hashes at the record's
 *   commit in the old clone equal the record's and those at HEAD here;
 * - the runner (and the CLI, for a case that runs it): every file has the
 *   same git blob at both commits, test files aside as in `release verify`.
 *
 * A moved record keeps its runs, hashes, model and date; its `commit`
 * becomes HEAD and `reanchored_from` keeps the old commit. Every other
 * record stays as it is. Without `--write` it prints the plan only. It needs
 * a clean tree here (the history file aside), so HEAD holds what it checks.
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { readCase } from '../eval/case.ts';
import { DEFAULT_MODEL } from '../eval/config.ts';
import { HISTORY_FILE, parseHistory } from '../eval/records.ts';
import type { EvalRecord } from '../eval/records.ts';
import { atCommit, hashCase, hashTargets } from '../eval/targets.ts';
import { gateSplit, isGreenRun, runInputs } from './suite.ts';

/** The plan for every gating case of `root`, checked against the old clone `from`. */
export async function reanchorPlan(
  root: string,
  from: string,
  model: string = DEFAULT_MODEL,
): Promise<{ readonly head: string; readonly steps: ReanchorStep[] }> {
  const dirty = (await git(root, ['status', '--porcelain']))
    .split('\n')
    .filter((line) => line.trim() !== '' && line.slice(3) !== HISTORY_FILE);
  if (dirty.length > 0)
    throw new Error(
      `commit these first, HEAD must hold the tree: ${dirty.join(', ')}`,
    );
  const head = await git(root, ['rev-parse', 'HEAD']);
  const lines = (await Bun.file(join(root, HISTORY_FILE)).text()).split('\n');
  const records = lines.map((line) =>
    line.trim() === '' ? undefined : parseHistory(line)[0],
  );
  const steps: ReanchorStep[] = [];
  for (const name of (await gateSplit(root)).gating)
    steps.push(await caseStep(root, from, head, name, records, model));
  return { head, steps };
}

/** Rewrites the history file of `root`: each planned record gets HEAD as its commit. */
export async function writeReanchor(
  root: string,
  head: string,
  steps: readonly ReanchorStep[],
): Promise<number> {
  const path = join(root, HISTORY_FILE);
  const lines = (await Bun.file(path).text()).split('\n');
  let moved = 0;
  for (const step of steps) {
    if (step.line === undefined || step.from === undefined) continue;
    const record: unknown = JSON.parse(lines[step.line - 1] ?? '');
    if (typeof record !== 'object' || record === null) continue;
    const entries = Object.entries(record).flatMap(([key, value]) =>
      key === 'commit'
        ? [
            ['commit', head],
            ['reanchored_from', step.from],
          ]
        : key === 'reanchored_from'
          ? []
          : [[key, value]],
    );
    lines[step.line - 1] = JSON.stringify(Object.fromEntries(entries));
    moved += 1;
  }
  await writeFile(path, lines.join('\n'));
  return moved;
}

async function caseStep(
  root: string,
  from: string,
  head: string,
  name: string,
  records: readonly (EvalRecord | undefined)[],
  model: string,
): Promise<ReanchorStep> {
  const { targets } = await readCase(root, name);
  const caseHash = await hashCase(root, name, atCommit(head));
  const textHash = await hashTargets(root, targets, atCommit(head));
  const inputs = await runInputs(root, name);
  const candidates = records
    .flatMap((record, index) =>
      record === undefined ? [] : [{ record, line: index + 1 }],
    )
    .filter(
      ({ record }) =>
        record.case === name &&
        record.phase === 'green' &&
        record.model === model &&
        record.verdict !== 'rejected' &&
        record.dirty !== true &&
        record.case_hash === caseHash &&
        record.text_hash === textHash,
    )
    .toReversed();
  if (candidates.length === 0)
    return { case: name, reason: 'no green record on the case and text here' };
  for (const { record, line } of candidates) {
    if (await reachable(root, record.commit, head))
      return { case: name, reason: 'its record is in this history already' };
    if (!(await hasCommit(from, record.commit))) continue;
    const old = atCommit(record.commit);
    if (
      (await hashCase(from, name, old)) !== caseHash ||
      (await hashTargets(from, targets, old)) !== textHash
    )
      continue;
    const [before, after] = await Promise.all([
      blobs(from, record.commit, inputs),
      blobs(root, head, inputs),
    ]);
    if (before !== after) continue;
    if (!isGreenRun(record, model))
      return {
        case: name,
        reason: `the newest record on these inputs is not green (line ${line})`,
      };
    const count = after === '' ? 0 : after.split('\n').length;
    return {
      case: name,
      from: record.commit,
      line,
      reason: `case, text and ${count} input files identical`,
    };
  }
  return {
    case: name,
    reason: 'no record whose inputs are byte-identical to HEAD',
  };
}

/** `<blob> <path>` of every file under `paths` at `commit`, test files aside, sorted. */
async function blobs(
  root: string,
  commit: string,
  paths: readonly string[],
): Promise<string> {
  const listed = await git(root, ['ls-tree', '-r', commit, '--', ...paths]);
  return listed
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [meta = '', path = ''] = line.split('\t');
      return `${meta.split(' ')[2] ?? ''} ${path}`;
    })
    .filter((line) => !line.endsWith('.test.ts'))
    .toSorted()
    .join('\n');
}

/** Whether `commit` is in the history of `head`: a squashed branch's commit may be in the clone but not in it. */
async function reachable(
  root: string,
  commit: string,
  head: string,
): Promise<boolean> {
  if (!(await hasCommit(root, commit))) return false;
  const result = await exec(
    ['git', 'merge-base', '--is-ancestor', commit, head],
    { cwd: root },
  );
  return result.code === 0;
}

async function hasCommit(root: string, commit: string): Promise<boolean> {
  if (!/^[0-9a-f]{7,64}$/.test(commit)) return false;
  const result = await exec(['git', 'cat-file', '-e', `${commit}^{commit}`], {
    cwd: root,
  });
  return result.code === 0;
}

async function git(root: string, args: readonly string[]): Promise<string> {
  const result = await exec(['git', ...args], { cwd: root });
  if (result.code !== 0)
    throw new Error(`git ${args[0] ?? ''} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** What happens to one gating case. */
export interface ReanchorStep {
  readonly case: string;
  /** The old commit of the record that moves; absent when none does. */
  readonly from?: string;
  /** The record's line in the history file, 1-based; absent when none moves. */
  readonly line?: number;
  readonly reason: string;
}
