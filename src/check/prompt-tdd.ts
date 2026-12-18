import { join } from 'node:path';
/**
 * Prompt-TDD rule (docs/plan/evals.md, section 9.1; ADR 0002): skill and agent text changes
 * test first. Prompt text is every file inside the plugin's skill and agent
 * locations (`src/eval/targets.ts`, read from `.claude-plugin/plugin.json`),
 * and the plugin's hooks, which count as text of every agent; the tool
 * guards in `hooks/guards/` are unit-tested and need no case. A changed file
 * there that belongs to no skill or agent is a finding: the rule fails
 * closed.
 *
 * For every skill or agent whose files differ from the base (changes of
 * whitespace amount and blank lines exempt), the diff must add or change a
 * case tagged with it, and `evals/history.jsonl` must hold, for that case
 * as it is now (`case_hash`),
 *
 * - a valid `red` record on the text at the base: exactly 3 runs that are
 *   red when recomputed (2 or 3 failed on a check, none rejected), and
 * - a valid `green` record on the text as it is now: exactly 3 runs, all
 *   passed,
 *
 * both on the pinned model and the same runner. Any red record of the same
 * text and case that is weak or a counter-check, and any green record that
 * is not green, blocks: a case is not re-run until it goes the wanted way;
 * it is sharpened, which changes its hash (docs/plan/evals.md, 9.1).
 *
 * A skill or agent that is deleted needs an `ablation` record of a case
 * tagged with it, run before the deletion on the base text and the current
 * case: 3 runs per arm, none rejected, a delta of 0 or less. A skill or
 * agent renamed or folded into another changed one is covered instead when
 * every case tagged with it is tagged with the other too and none is
 * insurance, and one of them, tagged with it already at the base (under its
 * old name if its folder was renamed), changed and has valid red (base
 * text) and green (current text) records. A same-behaviour change (body
 * byte-identical, frontmatter the same object once repaired), named in the
 * PR body as a narrowing, with no tagged case changed, is covered by a
 * green record of 3 of 3 alone (`./narrowing.ts`). Pure code: it reads git,
 * the case files, the records and the PR body, never a model or the runner.
 */
import { readCase } from '../eval/case.ts';
import { DEFAULT_MODEL } from '../eval/config.ts';
import {
  HISTORY_FILE,
  delta,
  greenVerdict,
  readHistory,
  redVerdict,
} from '../eval/records.ts';
import type { EvalRecord, RunResult } from '../eval/records.ts';
import {
  CASES_DIR,
  HOOKS_DIR,
  WORKTREE,
  agentTargets,
  atCommit,
  caseNames,
  hashCase,
  hashTargets,
  isGuardFile,
  isHookFile,
  isPromptText,
  layoutPaths,
  pluginLayout,
  targetOf,
} from '../eval/targets.ts';
import type { PluginLayout } from '../eval/targets.ts';
import {
  namedNarrowings,
  narrowingRecordProblem,
  notNarrowing,
} from './narrowing.ts';
import { prBody } from './pr-body.ts';
import { baseCommit, exec, isRecord, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'prompt-tdd';
const EVALS_LIB = 'evals/lib';
/** A file directly in `evals/cases/`, shared by the cases. */
const SHARED_CASE_FILE = /^evals\/cases\/[^/]+$/;
const RUNS = 3;

export async function checkPromptTdd(
  root: string,
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  const base = await baseCommit(root, env);
  if (base === undefined)
    return {
      rule: RULE,
      findings: [],
      notices: ['no base branch found: prompt text not compared, skipped'],
    };
  const head = await pluginLayout(root, WORKTREE);
  const before = await pluginLayout(root, atCommit(base));
  const changed = await changedPromptFiles(root, base, [head, before]);
  const findings: Finding[] = [];
  const byTarget = new Map<string, string[]>();
  const agents = changed.some(isHookFile)
    ? await agentTargets(root, WORKTREE)
    : [];
  for (const path of changed) {
    if (isHookFile(path) && agents.length > 0) {
      for (const agent of agents)
        byTarget.set(agent, [...(byTarget.get(agent) ?? []), path]);
      continue;
    }
    const target = targetOf(path, head) ?? targetOf(path, before);
    if (target === undefined) {
      findings.push({
        file: path,
        message: `${path} is in the plugin's skills or agents but belongs to no skill (<skills dir>/<name>/…) or agent (<agents dir>/<name>.md)`,
      });
      continue;
    }
    byTarget.set(target, [...(byTarget.get(target) ?? []), path]);
  }
  if (byTarget.size === 0) return { rule: RULE, findings, notices: [] };
  let records: EvalRecord[];
  try {
    records = await readHistory(root);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    findings.push({ file: HISTORY_FILE, message });
    return { rule: RULE, findings, notices: [] };
  }
  const cases = await taggedCases(root);
  const changedCases = await changedCaseNames(root, base);
  const present = new Set(
    (await repoFiles(root))
      .map((path) => targetOf(path, head))
      .filter((target) => target !== undefined),
  );
  let named: Set<string> | undefined;
  for (const [target, paths] of [...byTarget].toSorted(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const tagged = cases.filter((entry) => entry.targets.includes(target));
    const file = paths[0];
    let problem = present.has(target)
      ? await changeProblem(root, base, target, tagged, changedCases, records)
      : await deletionProblem(root, base, target, tagged, records, {
          changedCases,
          changedTargets: new Set(
            [...byTarget.keys()].filter((other) => present.has(other)),
          ),
        });
    if (problem !== undefined && present.has(target)) {
      named ??= await bodyNarrowings(root, env);
      if (named.has(target)) {
        const narrowing = await narrowingProblem(
          root,
          base,
          paths,
          tagged,
          records,
          changedCases,
        );
        problem =
          narrowing === undefined
            ? undefined
            : `${problem}; named as a narrowing, but ${narrowing}`;
      }
    }
    if (problem !== undefined)
      findings.push({
        ...(file === undefined ? {} : { file }),
        message: problem,
      });
  }
  return { rule: RULE, findings, notices: [] };
}

/**
 * Why a changed skill or agent is not covered, `undefined` when one added or
 * changed case tagged with it has a valid red and green record.
 */
async function changeProblem(
  root: string,
  base: string,
  target: string,
  tagged: readonly TaggedCase[],
  changedCases: ReadonlySet<string>,
  records: readonly EvalRecord[],
): Promise<string | undefined> {
  const candidates = tagged.filter((entry) => changedCases.has(entry.name));
  if (candidates.length === 0)
    return `${target} changed, but no case tagged ${target} was added or changed (write the case first: docs/plan/evals.md, section 9.1)`;
  const problems: string[] = [];
  for (const entry of candidates) {
    const problem = await recordProblem(root, base, entry, records);
    if (problem === undefined) return undefined;
    problems.push(`${entry.name}: ${problem}`);
  }
  return `${target} changed without valid eval records: ${problems.join('; ')}`;
}

/** The targets the PR body names as narrowings; none without a body. */
async function bodyNarrowings(
  root: string,
  env: Record<string, string | undefined>,
): Promise<Set<string>> {
  try {
    const found = await prBody(root, env);
    return found === undefined ? new Set() : namedNarrowings(found.body);
  } catch {
    return new Set();
  }
}

/**
 * Why a change named as a narrowing is not covered as one, `undefined`
 * when every changed file is a same-behaviour change, neither a tagged case
 * nor shared eval code (`evals/lib/`, files directly in `evals/cases/`)
 * changed in this diff, and every tagged case has a green record of 3 of 3
 * on the new text (`./narrowing.ts`).
 */
async function narrowingProblem(
  root: string,
  base: string,
  paths: readonly string[],
  tagged: readonly TaggedCase[],
  records: readonly EvalRecord[],
  changedCases: ReadonlySet<string>,
): Promise<string | undefined> {
  for (const path of paths) {
    const shown = await exec(['git', 'show', `${base}:${path}`], { cwd: root });
    const file = Bun.file(join(root, path));
    const reason = notNarrowing(
      path,
      shown.code === 0 ? shown.stdout : undefined,
      (await file.exists()) ? await file.text() : undefined,
    );
    if (reason !== undefined) return reason;
  }
  if (tagged.length === 0) return 'no case is tagged with it';
  const shared = await changedSharedEvalCode(root, base);
  if (shared !== undefined)
    return `${shared} changed in this PR: shared eval code can make a case easier, which needs red and green`;
  const changed = tagged.find((entry) => changedCases.has(entry.name));
  if (changed !== undefined)
    return `its case ${changed.name} changed in this PR, which needs red and green`;
  for (const entry of tagged) {
    const reason = narrowingRecordProblem(records, entry.name, {
      head: await hashTargets(root, entry.targets, WORKTREE),
      caseHash: await hashCase(root, entry.name, WORKTREE),
    });
    if (reason !== undefined) return reason;
  }
  return undefined;
}

/** The first changed file of shared eval code, untracked ones included. */
async function changedSharedEvalCode(
  root: string,
  base: string,
): Promise<string | undefined> {
  const dirs = [EVALS_LIB, CASES_DIR];
  const diff = await exec(
    ['git', 'diff', '--name-only', '--no-renames', base, '--', ...dirs],
    { cwd: root },
  );
  const untracked = await exec(
    ['git', 'ls-files', '--others', '--exclude-standard', '--', ...dirs],
    { cwd: root },
  );
  return `${diff.stdout}\n${untracked.stdout}`
    .split('\n')
    .find(
      (path) => path.startsWith(`${EVALS_LIB}/`) || SHARED_CASE_FILE.test(path),
    );
}

async function deletionProblem(
  root: string,
  base: string,
  target: string,
  tagged: readonly TaggedCase[],
  records: readonly EvalRecord[],
  fold: Fold,
): Promise<string | undefined> {
  const foldable = tagged.every(
    (entry) =>
      !entry.insurance &&
      entry.targets.some((other) => fold.changedTargets.has(other)),
  );
  for (const entry of tagged) {
    const folded =
      foldable &&
      fold.changedCases.has(entry.name) &&
      (await tagsAtBase(root, base, entry.name)).includes(target) &&
      (await recordProblem(root, base, entry, records)) === undefined;
    if (folded) return undefined;
    const text = await hashTargets(root, entry.targets, atCommit(base));
    const caseHash = await hashCase(root, entry.name, WORKTREE);
    const found = records.some(
      (record) =>
        record.phase === 'ablation' &&
        record.case === entry.name &&
        record.text_hash === text &&
        record.case_hash === caseHash &&
        record.model === DEFAULT_MODEL &&
        validAblation(record.runs, record.without ?? []),
    );
    if (found) return undefined;
  }
  return `${target} deleted without a valid ablation record (3 runs per arm, delta 0 or less, run before the deletion) of a case tagged ${target}, or a changed case tagged with it and the skill or agent it was folded into, with valid red and green records`;
}

async function recordProblem(
  root: string,
  base: string,
  entry: TaggedCase,
  records: readonly EvalRecord[],
): Promise<string | undefined> {
  const caseHash = await hashCase(root, entry.name, WORKTREE);
  const baseText = await hashTargets(root, entry.targets, atCommit(base));
  const headText = await hashTargets(root, entry.targets, WORKTREE);
  const own = records.filter((record) => record.case === entry.name);
  const red = pick(own, 'red', baseText, caseHash);
  if (red.kind === 'problem') return `red record ${red.reason}`;
  const green = pick(own, 'green', headText, caseHash);
  if (green.kind === 'problem') return `green record ${green.reason}`;
  if (red.record.runner !== green.record.runner)
    return `red and green ran on different runners (${red.record.runner}, ${green.record.runner})`;
  return undefined;
}

/**
 * The valid record of a phase for one text and case, or why there is none.
 * A record of the same hashes that went the other way blocks.
 */
function pick(
  records: readonly EvalRecord[],
  phase: 'red' | 'green',
  textHash: string,
  caseHash: string,
): Picked {
  const ofPhase = records.filter((record) => record.phase === phase);
  if (ofPhase.length === 0) return { kind: 'problem', reason: 'missing' };
  const sameCase = ofPhase.filter((record) => record.case_hash === caseHash);
  if (sameCase.length === 0)
    return {
      kind: 'problem',
      reason: 'is stale: the case changed after it ran',
    };
  const same = sameCase.filter((record) => record.text_hash === textHash);
  if (same.length === 0)
    return {
      kind: 'problem',
      reason: `is stale: the text it ran against is not the ${phase === 'red' ? 'base' : 'current'} text`,
    };
  const blocking = same.find((record) => blocks(record));
  if (blocking !== undefined)
    return {
      kind: 'problem',
      reason: `of the same text and case ${outcome(blocking)}: sharpen the case instead of running again (docs/plan/evals.md, 9.1)`,
    };
  let reason = '';
  for (const record of same.toReversed()) {
    const invalid = invalidity(record);
    if (invalid === undefined) return { kind: 'ok', record };
    reason ||= invalid;
  }
  return { kind: 'problem', reason: `is not valid: ${reason}` };
}

/** A record that went the other way than its phase wants; rejected runs do not count. */
function blocks(record: EvalRecord): boolean {
  if (record.phase === 'red') {
    const verdict = redVerdict(record.runs);
    return verdict === 'weak' || verdict === 'counter-check';
  }
  return greenVerdict(record.runs) === 'not-green';
}

function outcome(record: EvalRecord): string {
  const passed = record.runs.filter((run) => run.pass).length;
  return record.phase === 'red'
    ? `is ${redVerdict(record.runs)}`
    : `passed ${passed} of ${record.runs.length}`;
}

/** Why a record of the right hashes does not count, `undefined` when it does. */
function invalidity(record: EvalRecord): string | undefined {
  if (record.runs.length !== RUNS)
    return `it has ${record.runs.length} runs, needs ${RUNS}`;
  if (record.model !== DEFAULT_MODEL)
    return `it ran on ${record.model}, not the pinned ${DEFAULT_MODEL}`;
  const recomputed =
    record.phase === 'red'
      ? redVerdict(record.runs)
      : greenVerdict(record.runs);
  if (recomputed !== record.phase)
    return `its runs are ${recomputed}, not ${record.phase}`;
  if (record.verdict !== recomputed)
    return `its verdict ${record.verdict} does not match its runs (${recomputed})`;
  return undefined;
}

/**
 * The tags a case carried at `base`, under its name there when the diff
 * renamed its folder; none for a case the diff added. A tag added in the
 * same diff cannot fold a deleted skill into another.
 */
async function tagsAtBase(
  root: string,
  base: string,
  name: string,
): Promise<readonly string[]> {
  const renamed = await exec(
    ['git', 'diff', '--name-status', '-M', base, '--', CASES_DIR],
    { cwd: root },
  );
  let before = name;
  for (const line of renamed.stdout.split('\n')) {
    const [status = '', from = '', to = ''] = line.split('\t');
    const own = /^evals\/cases\/([^/]+)\//;
    if (status.startsWith('R') && own.exec(to)?.[1] === name)
      before = own.exec(from)?.[1] ?? name;
  }
  const shown = await exec(
    ['git', 'show', `${base}:${CASES_DIR}/${before}/case.yaml`],
    { cwd: root },
  );
  if (shown.code !== 0) return [];
  const parsed: unknown = Bun.YAML.parse(shown.stdout);
  const tags = isRecord(parsed) ? parsed.tags : undefined;
  return Array.isArray(tags) ? tags.map(String) : [];
}

function validAblation(
  withRuns: readonly RunResult[],
  withoutRuns: readonly RunResult[],
): boolean {
  const counted = (runs: readonly RunResult[]): boolean =>
    runs.length === RUNS && runs.every((run) => run.rejected === undefined);
  return (
    counted(withRuns) &&
    counted(withoutRuns) &&
    delta(withRuns, withoutRuns) <= 0
  );
}

/**
 * Changed files in either layout, untracked ones included; changes of
 * whitespace amount and blank lines only are left out (joining two words is
 * not).
 */
async function changedPromptFiles(
  root: string,
  base: string,
  layouts: readonly PluginLayout[],
): Promise<string[]> {
  const prefixes = [...new Set([...layouts.flatMap(layoutPaths), HOOKS_DIR])];
  const diff = await exec(
    ['git', 'diff', '--name-only', '--no-renames', base, '--', ...prefixes],
    { cwd: root },
  );
  const untracked = await exec(
    ['git', 'ls-files', '--others', '--exclude-standard', '--', ...prefixes],
    { cwd: root },
  );
  const changed: string[] = [];
  for (const path of diff.stdout.split('\n').filter((line) => line !== '')) {
    const substantive = await exec(
      [
        'git',
        'diff',
        '--quiet',
        '--ignore-space-change',
        '--ignore-blank-lines',
        base,
        '--',
        path,
      ],
      { cwd: root },
    );
    if (substantive.code !== 0) changed.push(path);
  }
  const added = untracked.stdout.split('\n').filter((line) => line !== '');
  return [...new Set([...changed, ...added])]
    .filter(
      (path) =>
        (isHookFile(path) && !isGuardFile(path)) ||
        layouts.some((layout) => isPromptText(path, layout)),
    )
    .toSorted();
}

/** Case names with a file that differs from the base, untracked files included. */
async function changedCaseNames(
  root: string,
  base: string,
): Promise<Set<string>> {
  const diff = await exec(
    ['git', 'diff', '--name-only', '--no-renames', base, '--', CASES_DIR],
    { cwd: root },
  );
  const untracked = await exec(
    ['git', 'ls-files', '--others', '--exclude-standard', '--', CASES_DIR],
    { cwd: root },
  );
  const names = `${diff.stdout}\n${untracked.stdout}`
    .split('\n')
    .map((path) => /^evals\/cases\/([^/]+)\//.exec(path)?.[1])
    .filter((name) => name !== undefined);
  return new Set(names);
}

async function taggedCases(root: string): Promise<TaggedCase[]> {
  const names = await caseNames(root);
  return Promise.all(
    names.map(async (name) => {
      const evalCase = await readCase(root, name);
      return {
        name,
        targets: evalCase.targets,
        insurance: evalCase.tags.includes('insurance'),
      };
    }),
  );
}

type Picked =
  | { readonly kind: 'ok'; readonly record: EvalRecord }
  | { readonly kind: 'problem'; readonly reason: string };

/**
 * What a deleted target folded into another needs: every case tagged with
 * it also tagged with a skill or agent this diff changed, none of them
 * insurance, and one changed case with valid red and green records.
 */
interface Fold {
  readonly changedCases: ReadonlySet<string>;
  /** Present skills and agents whose text this diff changed. */
  readonly changedTargets: ReadonlySet<string>;
}

interface TaggedCase {
  readonly name: string;
  readonly targets: readonly string[];
  readonly insurance: boolean;
}
