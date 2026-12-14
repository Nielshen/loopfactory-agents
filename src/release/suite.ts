/**
 * The full-suite record a release needs (docs/plan/evals.md, section 9.5;
 * docs/plan/build/step-14-domain-skills.md). CI cannot run the suite (it
 * needs the owner's login), so the release workflow reads what
 * `loopfactory eval green --all` wrote into `evals/history.jsonl` and
 * requires, for every case of a shipped target in the tree:
 *
 * - a `green` record with 3 of 3 runs passing, recomputed from its runs, on
 *   the pinned model, not marked dirty;
 * - whose `case_hash` and `text_hash` equal the hashes of the case folder
 *   and of its targets' text in the tree (a skill's folder, an agent's file
 *   with the plugin's hooks); and
 * - whose `commit` differs from the tree in none of the files the run
 *   itself depended on: the eval library and runner (`evals/lib/`, the
 *   runner's `package.json` and lockfile, `src/eval.ts` and `src/eval/`),
 *   and, for a case that runs the CLI (its fixture sources
 *   `evals/lib/offer-cli.sh`, or a check imports from `src/`), `bin/` and
 *   `src/`. Test files (`*.test.ts`) never run in a case and do not count
 *   (`src/eval/inputs.ts`). When that commit is not in the clone, as after
 *   a squash merge of the branch it ran on, the record's `inputs_hash`
 *   must equal the hash of the same inputs at HEAD, and the working tree
 *   must not differ from HEAD in them; a record without one is skipped.
 *
 * The newest record on the case's current inputs decides (a rejected run,
 * stopped by a usage limit or a timeout, has no result and is skipped), so
 * a later miss is not hidden by an earlier green. A record so stays valid
 * per case while its inputs are unchanged, the idea
 * `prompt-tdd` uses (owner decision 2026-12-13): a change elsewhere in the
 * tree reruns only the cases it touches, not the whole suite.
 *
 * A case whose targets all live in `skills/in-progress` (not shipped) is run
 * and recorded by `eval green --all` but never gates a release (owner
 * decision 2026-12-12): what it guards does not reach a product. A case with
 * no target, or with one shipped target, gates.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { exec } from '../check/shared.ts';
import { readCase } from '../eval/case.ts';
import { DEFAULT_MODEL } from '../eval/config.ts';
import { inputsHash, runInputs } from '../eval/inputs.ts';
import { HISTORY_FILE, greenVerdict } from '../eval/records.ts';
import type { EvalRecord } from '../eval/records.ts';
import {
  IN_PROGRESS,
  WORKTREE,
  caseNames,
  hashCase,
  hashTargets,
} from '../eval/targets.ts';
import { VERSIONED_FILES } from './version.ts';

/** The files a release commit may change after the suite ran. */
export const RELEASE_FILES: readonly string[] = [
  HISTORY_FILE,
  ...VERSIONED_FILES,
];
const RUNS = 3;
const SHOWN_FILES = 5;

/** What keeps the working tree from carrying a full green suite; empty when nothing does. */
export async function suiteFindings(
  root: string,
  records: readonly EvalRecord[],
  model: string = DEFAULT_MODEL,
): Promise<string[]> {
  const names = (await gateSplit(root)).gating;
  if (names.length === 0)
    return ['no eval cases in evals/cases: a release needs the full suite'];
  const untracked = await untrackedFiles(root);
  if (untracked.length > 0)
    return [
      `untracked files, so no commit holds this tree: ${shortList(untracked)}`,
    ];
  return [...(await caseFindings(root, records, model)).values()];
}

/** Each gating case without a valid green record, with the reason. */
export async function caseFindings(
  root: string,
  records: readonly EvalRecord[],
  model: string = DEFAULT_MODEL,
): Promise<Map<string, string>> {
  const head = await exec(['git', 'rev-parse', 'HEAD'], { cwd: root });
  const diffs: Diffs = {
    changedSince: memo(async (commit: string) => changedFiles(root, commit)),
    ...(head.code === 0 ? { head: head.stdout.trim() } : {}),
  };
  const findings = new Map<string, string>();
  for (const name of (await gateSplit(root)).gating) {
    const finding = await caseFinding(root, name, records, model, diffs);
    if (finding !== undefined) findings.set(name, finding);
  }
  return findings;
}

/**
 * The cases of the tree, split into those that gate a release and those
 * whose targets all live in `skills/in-progress`, which are recorded only.
 */
export async function gateSplit(
  root: string,
): Promise<{ readonly gating: string[]; readonly recordedOnly: string[] }> {
  const gating: string[] = [];
  const recordedOnly: string[] = [];
  for (const name of await caseNames(root, WORKTREE)) {
    const { targets } = await readCase(root, name);
    (inProgressOnly(root, targets) ? recordedOnly : gating).push(name);
  }
  return { gating, recordedOnly };
}

/** True when every target is a skill whose folder is in `skills/in-progress`. */
function inProgressOnly(root: string, targets: readonly string[]): boolean {
  return (
    targets.length > 0 &&
    targets.every(
      (target) =>
        target.startsWith('skill:') &&
        existsSync(join(root, IN_PROGRESS, target.slice('skill:'.length))),
    )
  );
}

async function caseFinding(
  root: string,
  name: string,
  records: readonly EvalRecord[],
  model: string,
  diffs: Diffs,
): Promise<string | undefined> {
  const evalCase = await readCase(root, name);
  const caseHash = await hashCase(root, name, WORKTREE);
  const textHash = await hashTargets(root, evalCase.targets, WORKTREE);
  const inputs = await runInputs(root, name);
  const hashAt = memo(async (commit: string) =>
    inputsHash(root, commit, inputs),
  );
  const candidates = records
    .filter(
      (record) =>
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
    return `${name}: no green record on ${model} for the case and text in this tree (loopfactory eval green ${name})`;
  let newest: string | undefined;
  for (const record of candidates) {
    const extra = await inputChanges(record, inputs, diffs, hashAt);
    if (typeof extra === 'string') {
      newest ??= `its record's commit ${record.commit} is not in this clone${extra}`;
      continue;
    }
    if (extra.length > 0) {
      newest ??= `its inputs changed since its run at ${record.commit.slice(0, 12)}: ${shortList(extra)}`;
      continue;
    }
    // The newest record on these inputs decides: a later miss is not hidden by an earlier green.
    if (isGreenRun(record, model)) return undefined;
    const passed = record.runs.filter((run) => run.pass).length;
    return `${name}: the newest record on these inputs is not green (${passed}/${record.runs.length} at ${record.commit.slice(0, 12)})`;
  }
  return `${name}: no green record for this tree; ${newest ?? ''}`;
}

/**
 * The inputs that differ between the record's run and the working tree, or,
 * when that is unknown because the record's commit is not in the clone (a
 * squash merge drops a branch's commits), why its `inputs_hash` cannot
 * stand in: it is compared with the hash at HEAD (`hashAt`), and HEAD with
 * the working tree. The reason is empty for a record without the hash.
 */
async function inputChanges(
  record: EvalRecord,
  inputs: readonly string[],
  diffs: Diffs,
  hashAt: (commit: string) => Promise<string>,
): Promise<string[] | string> {
  const changed = await diffs.changedSince(record.commit);
  if (changed !== undefined) return onlyInputs(changed, inputs);
  if (record.inputs_hash === undefined) return '';
  if (diffs.head === undefined) return ', and HEAD names no commit';
  if (record.inputs_hash !== (await hashAt(diffs.head)))
    return ", and its inputs hash differs from HEAD's";
  const sinceHead = await diffs.changedSince(diffs.head);
  return sinceHead === undefined
    ? ', and git cannot diff the working tree against HEAD'
    : onlyInputs(sinceHead, inputs);
}

/** The files among `changed` under `inputs`, test files aside. */
function onlyInputs(
  changed: readonly string[],
  inputs: readonly string[],
): string[] {
  return changed.filter(
    (file) =>
      !file.endsWith('.test.ts') &&
      inputs.some((path) =>
        path.endsWith('/') ? file.startsWith(path) : file === path,
      ),
  );
}

/** A green record of 3 passing runs on `model`, not dirty. */
export function isGreenRun(record: EvalRecord, model: string): boolean {
  return (
    record.phase === 'green' &&
    record.verdict === 'green' &&
    record.model === model &&
    record.dirty !== true &&
    record.runs.length === RUNS &&
    greenVerdict(record.runs) === 'green'
  );
}

/** Files that differ between `commit` and the working tree; `undefined` for an unknown commit. */
async function changedFiles(
  root: string,
  commit: string,
): Promise<string[] | undefined> {
  if (!/^[0-9a-f]{7,64}$/.test(commit)) return undefined;
  const diff = await exec(
    ['git', 'diff', '--name-only', '--no-renames', commit, '--'],
    { cwd: root },
  );
  if (diff.code !== 0) return undefined;
  return diff.stdout.split('\n').filter((file) => file !== '');
}

async function untrackedFiles(root: string): Promise<string[]> {
  const listed = await exec(
    ['git', 'ls-files', '--others', '--exclude-standard'],
    { cwd: root },
  );
  if (listed.code !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr.trim()}`);
  return listed.stdout.split('\n').filter((file) => file !== '');
}

function shortList(files: readonly string[]): string {
  const shown = files.slice(0, SHOWN_FILES).join(', ');
  return files.length > SHOWN_FILES
    ? `${shown} and ${files.length - SHOWN_FILES} more`
    : shown;
}

function memo<T>(
  load: (key: string) => Promise<T>,
): (key: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return async (key) => {
    const known = cache.get(key);
    if (known !== undefined) return known;
    const loading = load(key);
    cache.set(key, loading);
    return loading;
  };
}

/** How the working tree differs from a commit, and the commit HEAD names when there is one. */
interface Diffs {
  readonly changedSince: (commit: string) => Promise<string[] | undefined>;
  readonly head?: string;
}
