/**
 * `loopfactory eval` (docs/plan/evals.md, section 9): runs eval cases live and appends one
 * record per case to `evals/history.jsonl`.
 *
 *   loopfactory eval red [--changed] [case|tag ...]       the base text: with the plugin and without
 *   loopfactory eval green [--changed] [case|tag ...]     the working tree's text, with the plugin
 *   loopfactory eval ablation [--all] [case|tag ...]      the working tree's text, with and without
 *   loopfactory eval green --all                          the full suite, as a release needs it
 *
 * Options: `--runs <n>` (default 3), `--model <id>` (default the pinned
 * model), `--dry-run` (build the fixture and the config, print the config
 * path, run nothing), `--all` (every case, nothing beside it). `--changed`
 * picks the cases tagged with a skill or agent that differs from the base.
 * An argument with a `:` or `insurance` is a tag; any other is a case name.
 *
 * Before any run the text and the case are hashed and copied into the run's
 * folder (the plugin, with its `hooks/` and the marketplace's opt-in
 * plugins, from the base commit for `red`, from the working tree otherwise; the case with `evals/lib`, and the CLI's
 * `bin/` and `src/` with a link to the installed packages, so a fixture can
 * offer `loopfactory` to the run and a check can reuse its pure code); the
 * runs load only those copies, and the folder is removed afterwards (kept
 * with `--dry-run`).
 *
 * Live runs use the maintainer's Claude Code login and cost money: never in
 * CI on a product or fork PR. The runner (promptfoo and the Agent SDK) is
 * installed into `evals/node_modules` on first use, never by the root
 * install. The runner gets an allowlisted environment, with promptfoo's and
 * Claude Code's telemetry switched off (`src/eval/isolation.ts`).
 *
 * Exit codes: 0 every case reached the phase's goal (red: red or
 * counter-check; green: green); 1 a case did not; 2 usage or setup error.
 */
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Io } from './check.ts';
import { baseCommit, exec } from './check/shared.ts';
import { readCase } from './eval/case.ts';
import type { EvalCase } from './eval/case.ts';
import { DEFAULT_MODEL, promptfooConfig } from './eval/config.ts';
import type { Arm } from './eval/config.ts';
import { keepFailure } from './eval/failures.ts';
import { dirtyInputs, inputsHash, runInputs } from './eval/inputs.ts';
import { fixtureEnv, runnerEnv } from './eval/isolation.ts';
import {
  appendRecord,
  delta,
  greenVerdict,
  redVerdict,
} from './eval/records.ts';
import type { EvalRecord, Phase, RunResult, Verdict } from './eval/records.ts';
import { ensureRunner, runnerName } from './eval/runner.ts';
import { snapshot } from './eval/snapshot.ts';
import {
  CASES_DIR,
  HOOKS_DIR,
  MANIFEST,
  WORKTREE,
  agentTargets,
  atCommit,
  caseNames,
  hashCase,
  hashTargets,
  isHookFile,
  isPromptText,
  layoutPaths,
  pluginLayout,
  targetOf,
  targetPlugins,
} from './eval/targets.ts';
import type { Source } from './eval/targets.ts';

const USAGE =
  'usage: loopfactory eval <red|green|ablation> [--changed | --all] [--runs <n>] [--model <id>] [--dry-run] [case|tag ...]';
const PHASES: readonly string[] = ['red', 'green', 'ablation'];
/** The CLI a fixture may offer to the run and a check may import. */
const CLI_PATHS: readonly string[] = ['bin', 'src', 'config', 'package.json'];

export async function evalCommand(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const options = parseEvalArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const base = await baseCommit(root, env);
  if (base === undefined && options.phase !== 'ablation') {
    io.error('eval: no base branch found to compare with');
    return 2;
  }
  let names: string[];
  try {
    names = await selectCases(root, options, base);
  } catch (error) {
    io.error(`eval: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
  if (names.length === 0) {
    io.log('eval: no case selected');
    return 0;
  }
  let reached = true;
  for (const name of names) {
    try {
      const evalCase = await readCase(root, name);
      const outcome = await runCase(root, evalCase, options, base, env, io);
      if (outcome !== undefined && !reachedGoal(options.phase, outcome.verdict))
        reached = false;
    } catch (error) {
      io.error(
        `eval ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 2;
    }
  }
  return reached ? 0 : 1;
}

export function parseEvalArgs(
  args: readonly string[],
): EvalOptions | undefined {
  const [phase, ...rest] = args;
  if (phase === undefined || !PHASES.includes(phase)) return undefined;
  const options: {
    all: boolean;
    changed: boolean;
    dryRun: boolean;
    runs: number;
    model: string;
    selectors: string[];
  } = {
    all: false,
    changed: false,
    dryRun: false,
    runs: 3,
    model: DEFAULT_MODEL,
    selectors: [],
  };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? '';
    const value = rest[index + 1];
    if (arg === '--changed') options.changed = true;
    else if (arg === '--all') options.all = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (
      arg === '--runs' &&
      value !== undefined &&
      /^[1-9]\d*$/.test(value)
    ) {
      options.runs = Number(value);
      index += 1;
    } else if (arg === '--model' && value !== undefined && value !== '') {
      options.model = value;
      index += 1;
    } else if (arg.startsWith('-')) return undefined;
    else options.selectors.push(arg);
  }
  if (options.changed && phase === 'ablation') return undefined;
  if (options.all && (options.changed || options.selectors.length > 0))
    return undefined;
  if (!options.changed && !options.all && options.selectors.length === 0)
    return undefined;
  return { ...options, phase: phase as Phase };
}

/**
 * The cases to run: named ones, those carrying a named tag, with
 * `--changed` those tagged with a skill or agent that differs from `base`,
 * and with `--all` every case.
 */
export async function selectCases(
  root: string,
  options: Pick<EvalOptions, 'changed' | 'selectors'> & { all?: boolean },
  base: string | undefined,
): Promise<string[]> {
  const all = await caseNames(root);
  if (options.all === true) return all;
  const tags = new Map<string, readonly string[]>();
  for (const name of all) tags.set(name, (await readCase(root, name)).tags);
  const wanted = new Set<string>();
  for (const selector of options.selectors) {
    if (all.includes(selector)) {
      wanted.add(selector);
      continue;
    }
    const tagged = all.filter((name) => tags.get(name)?.includes(selector));
    if (tagged.length === 0)
      throw new Error(`no case and no tag named ${selector}`);
    for (const name of tagged) wanted.add(name);
  }
  if (options.changed && base !== undefined) {
    const changed = await changedTargets(root, base);
    for (const name of all)
      if (tags.get(name)?.some((tag) => changed.has(tag))) wanted.add(name);
  }
  return [...wanted].toSorted();
}

/** The skill and agent targets whose files differ between `base` and the working tree. */
async function changedTargets(
  root: string,
  base: string,
): Promise<Set<string>> {
  const head = await pluginLayout(root, WORKTREE);
  const before = await pluginLayout(root, atCommit(base));
  const prefixes = [
    ...new Set([...layoutPaths(head), ...layoutPaths(before), HOOKS_DIR]),
  ];
  const diff = await exec(
    ['git', 'diff', '--name-only', '--no-renames', base, '--', ...prefixes],
    { cwd: root },
  );
  const untracked = await exec(
    ['git', 'ls-files', '--others', '--exclude-standard', '--', ...prefixes],
    { cwd: root },
  );
  const paths = `${diff.stdout}\n${untracked.stdout}`
    .split('\n')
    .filter((path) => path !== '');
  const targets = paths
    .filter((path) => isPromptText(path, head) || isPromptText(path, before))
    .map((path) => targetOf(path, head) ?? targetOf(path, before));
  const hooks = paths.some(isHookFile)
    ? await agentTargets(root, WORKTREE)
    : [];
  return new Set(
    [...targets, ...hooks].filter((target) => target !== undefined),
  );
}

function reachedGoal(phase: Phase, verdict: Verdict): boolean {
  if (phase === 'red') return verdict === 'red' || verdict === 'counter-check';
  if (phase === 'green') return verdict === 'green';
  return verdict === 'ablation';
}

async function runCase(
  root: string,
  evalCase: EvalCase,
  options: EvalOptions,
  base: string | undefined,
  env: Record<string, string | undefined>,
  io: Io,
): Promise<EvalRecord | undefined> {
  const runDir = await mkdtemp(
    join(tmpdir(), `loopfactory-eval-${evalCase.name}-`),
  );
  try {
    return await runInDir(root, runDir, evalCase, options, base, env, io);
  } finally {
    if (!options.dryRun) await rm(runDir, { recursive: true, force: true });
  }
}

async function runInDir(
  root: string,
  runDir: string,
  evalCase: EvalCase,
  options: EvalOptions,
  base: string | undefined,
  env: Record<string, string | undefined>,
  io: Io,
): Promise<EvalRecord | undefined> {
  const headCommit = await head(root);
  const textSource: Source =
    options.phase === 'red' && base !== undefined ? atCommit(base) : WORKTREE;
  const textCommit =
    textSource.kind === 'commit' ? textSource.commit : headCommit;
  const frozen = await freeze(root, runDir, evalCase, textSource);
  const inputs = await runInputs(root, evalCase.name);
  const inputsAtHead = await inputsHash(root, headCommit, inputs);
  const inputsDirty = (await dirtyInputs(root, inputs)).length > 0;
  const copy = await readCase(frozen.repo, evalCase.name);
  const workspace = join(runDir, 'workspace');
  await buildFixture(frozen.repo, copy.name, workspace, env);
  const arms: Arm[] = [
    {
      label: 'with',
      pluginDirs: [
        frozen.plugin,
        ...frozen.optIn.map((dir) => join(frozen.plugin, dir)),
      ],
    },
  ];
  if (options.phase !== 'green') arms.push({ label: 'without' });
  const config = promptfooConfig({
    evalCase: copy,
    root: frozen.repo,
    workspace,
    libDir: join(frozen.repo, 'evals', 'lib'),
    model: options.model,
    runs: options.runs,
    arms,
    ...(env.PATH === undefined ? {} : { path: env.PATH }),
  });
  const configFile = join(runDir, 'promptfooconfig.yaml');
  await writeFile(configFile, `${JSON.stringify(config, undefined, 2)}\n`);
  io.log(`eval ${evalCase.name}: ${options.phase}, config ${configFile}`);
  if (options.dryRun) return undefined;
  await ensureRunner(root);
  const resultsFile = join(runDir, 'results.json');
  const run = await exec(
    [
      process.execPath,
      '--bun',
      join(root, 'evals', 'lib', 'run.ts'),
      configFile,
      resultsFile,
    ],
    {
      cwd: join(root, 'evals'),
      env: runnerEnv(env, {
        PROMPTFOO_CONFIG_DIR: join(runDir, 'promptfoo-home'),
      }),
    },
  );
  if (run.code !== 0)
    throw new Error(
      `runner failed (exit ${run.code}): ${run.stderr.trim().slice(-800)}`,
    );
  const outcomes = parseOutcomes(await Bun.file(resultsFile).json());
  const withRuns = outcomes
    .filter((outcome) => outcome.arm === 'with')
    .map(toRunResult);
  const withoutRuns = outcomes
    .filter((outcome) => outcome.arm === 'without')
    .map(toRunResult);
  const verdict =
    options.phase === 'red'
      ? redVerdict(withRuns)
      : options.phase === 'green'
        ? greenVerdict(withRuns)
        : 'ablation';
  const dirty =
    inputsDirty ||
    frozen.caseHash !==
      (await hashCase(root, evalCase.name, atCommit(headCommit))) ||
    (textSource.kind === 'worktree' &&
      frozen.textHash !==
        (await hashTargets(root, evalCase.targets, atCommit(headCommit))));
  const record: EvalRecord = {
    phase: options.phase,
    case: evalCase.name,
    targets: evalCase.targets,
    commit: textCommit,
    ...(dirty ? { dirty } : {}),
    text_hash: frozen.textHash,
    case_hash: frozen.caseHash,
    // The runner ran from HEAD, so a red record (commit = base) still hashes HEAD's inputs; red records never gate a release.
    inputs_hash: inputsAtHead,
    model: options.model,
    runner: await runnerName(root),
    date: new Date().toISOString(),
    verdict,
    runs: withRuns,
    ...(options.phase === 'green'
      ? {}
      : { without: withoutRuns, delta: delta(withRuns, withoutRuns) }),
  };
  await appendRecord(root, record);
  io.log(summary(record));
  for (const [index, outcome] of outcomes.entries()) {
    io.log(
      `  ${outcome.arm}: ${outcome.pass ? 'pass' : `FAIL ${outcome.rejected ?? outcome.failed.join(', ')}`}; answer: ${outcome.answer.replaceAll('\n', ' ').slice(0, 160)}`,
    );
    if (outcome.pass) continue;
    const kept = await keepFailure(
      root,
      evalCase.name,
      record.date,
      index,
      outcome,
    );
    const first = outcome.messages?.[0] ?? outcome.rejected ?? '';
    io.log(`    kept in ${kept}: ${first.replaceAll('\n', ' ').slice(0, 300)}`);
  }
  return record;
}

/**
 * Hashes the text and the case, copies the plugin (at `textSource`) and the
 * case with `evals/lib` (from the working tree) into `runDir`, and hashes
 * again: a change while copying stops the run instead of recording text
 * that never ran. The copy holds every plugin of the marketplace; `optIn`
 * names the opt-in ones that hold a target of the case, which the `with`
 * arm loads beside the root plugin.
 */
async function freeze(
  root: string,
  runDir: string,
  evalCase: EvalCase,
  textSource: Source,
): Promise<Frozen> {
  const hashes = async (): Promise<[string, string]> => [
    await hashTargets(root, evalCase.targets, textSource),
    await hashCase(root, evalCase.name, WORKTREE),
  ];
  const [textHash, caseHash] = await hashes();
  const layout = await pluginLayout(root, textSource);
  const plugin = join(runDir, 'plugin');
  const repo = join(runDir, 'repo');
  await snapshot(
    root,
    textSource,
    [
      dirOf(MANIFEST),
      HOOKS_DIR,
      ...layout.pluginDirs.map((dir) => `${dir}/${dirOf(MANIFEST)}`),
      ...layoutPaths(layout),
    ],
    plugin,
  );
  const optIn = await targetPlugins(root, evalCase.targets, textSource);
  await snapshot(
    root,
    WORKTREE,
    [`${CASES_DIR}/${evalCase.name}`, 'evals/lib', ...CLI_PATHS],
    repo,
  );
  await symlink(join(root, 'node_modules'), join(repo, 'node_modules'));
  const [textAfter, caseAfter] = await hashes();
  if (textAfter !== textHash || caseAfter !== caseHash)
    throw new Error('the text or the case changed while it was copied');
  return { textHash, caseHash, plugin, optIn, repo };
}

function dirOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'));
}

export function summary(record: EvalRecord): string {
  const all = [...record.runs, ...(record.without ?? [])];
  const tokens = all.reduce((sum, run) => sum + (run.tokens ?? 0), 0);
  const cost = all.reduce((sum, run) => sum + (run.cost_usd ?? 0), 0);
  const passed = (runs: readonly RunResult[]): string =>
    `${runs.filter((run) => run.pass).length}/${runs.length}`;
  const without =
    record.without === undefined
      ? ''
      : `, without ${passed(record.without)}, delta ${record.delta ?? 0}`;
  return `eval ${record.case}: ${record.phase} -> ${record.verdict} (with ${passed(record.runs)}${without}; ${all.length} runs, ${tokens} tokens, about ${cost.toFixed(2)} USD list price)`;
}

async function buildFixture(
  root: string,
  name: string,
  workspace: string,
  env: Record<string, string | undefined>,
): Promise<void> {
  await exec(['mkdir', '-p', workspace], { cwd: root });
  const built = await exec(
    ['bash', join(root, CASES_DIR, name, 'fixture.sh')],
    { cwd: workspace, env: fixtureEnv(env) },
  );
  if (built.code !== 0)
    throw new Error(`fixture.sh failed: ${built.stderr.trim()}`);
}

async function head(root: string): Promise<string> {
  const result = await exec(['git', 'rev-parse', 'HEAD'], { cwd: root });
  return result.stdout.trim();
}

function toRunResult(outcome: RunOutcome): RunResult {
  return {
    pass: outcome.pass,
    failed: outcome.failed,
    ...(outcome.rejected === undefined ? {} : { rejected: outcome.rejected }),
    ...(outcome.turns === undefined ? {} : { turns: outcome.turns }),
    ...(outcome.tokens === undefined ? {} : { tokens: outcome.tokens }),
    ...(outcome.costUsd === undefined ? {} : { cost_usd: outcome.costUsd }),
  };
}

function parseOutcomes(value: unknown): RunOutcome[] {
  if (!Array.isArray(value)) throw new Error('runner results are not a list');
  return value.map((item: unknown) => {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('arm' in item) ||
      typeof item.arm !== 'string' ||
      !('pass' in item) ||
      typeof item.pass !== 'boolean' ||
      !('failed' in item) ||
      !Array.isArray(item.failed)
    )
      throw new Error('runner result has the wrong shape');
    const field = (key: string): unknown =>
      key in item ? (item as Record<string, unknown>)[key] : undefined;
    const rejected = field('rejected');
    const turns = field('turns');
    const tokens = field('tokens');
    const cost = field('costUsd');
    const answer = field('answer');
    const messages = field('messages');
    return {
      arm: item.arm,
      pass: item.pass,
      failed: item.failed.map(String),
      ...(Array.isArray(messages) ? { messages: messages.map(String) } : {}),
      ...(typeof rejected === 'string' ? { rejected } : {}),
      ...(typeof turns === 'number' ? { turns } : {}),
      ...(typeof tokens === 'number' ? { tokens } : {}),
      ...(typeof cost === 'number' ? { costUsd: cost } : {}),
      answer: typeof answer === 'string' ? answer : '',
    };
  });
}

interface Frozen {
  readonly textHash: string;
  readonly caseHash: string;
  /** The plugin copy: the root plugin the `with` arm loads. */
  readonly plugin: string;
  /** Opt-in plugins in the copy, by folder, that the `with` arm loads too. */
  readonly optIn: readonly string[];
  /** A repo-shaped copy holding the case and `evals/lib`. */
  readonly repo: string;
}

interface EvalOptions {
  readonly phase: Phase;
  readonly all: boolean;
  readonly changed: boolean;
  readonly dryRun: boolean;
  readonly runs: number;
  readonly model: string;
  readonly selectors: readonly string[];
}

interface RunOutcome {
  readonly arm: string;
  readonly pass: boolean;
  readonly failed: readonly string[];
  readonly messages?: readonly string[];
  readonly rejected?: string;
  readonly turns?: number;
  readonly tokens?: number;
  readonly costUsd?: number;
  readonly answer: string;
}
