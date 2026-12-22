/**
 * The runner of the language modules (docs/plan/build/step-22-toolchains.md,
 * part 1): for each project, the toolchains whose markers it holds
 * (`toolchainsAt`), and their `steps()` for one `ProjectContext`. `check`
 * calls it beside its own tools and reports the results like theirs.
 *
 * - A project whose toolchain lacks a step for a required gate is red.
 * - Gates map to the parts of `check`, so `--only` and the CI jobs stay:
 *   `format`; `lint`; `build` to `types`; `test` and `docs` (and the CI-only
 *   `coverage` and `mutation`) to `tests`; `unused`, `advisories`,
 *   `licences` and `sources` to `rules`; `artifact` to its own part. A step
 *   runs when one of its gates' parts is asked for. A `ci` step runs only in
 *   a CI run (`check --ci`).
 * - Steps of one lane run one after another in their project (they share a
 *   lock, such as cargo's `target/`); lanes and lane-less steps run side by
 *   side.
 * - A cacheable pass is keyed on the files git sees plus `stepKey` (command
 *   and environment) and is not run again (`src/check/result-cache.ts`); a
 *   step that shows its output on a pass keeps that output with the key.
 * - `stdoutEquals`: the step's stdout must equal the committed file.
 *   `sizeBudget`: after a pass the file must exist within its bytes; its size
 *   is printed with the change since the last run in this repo.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import {
  filesKey,
  passedOutput,
  recordPass,
  stateDir,
  toolKey,
} from '../check/result-cache.ts';
import { baseCommit, exec, isRecord } from '../check/shared.ts';
import type { LintLevel, ProjectConfig } from '../harness-config.ts';
import { nestedWebDirs } from '../shape.ts';
import { missingGates, stepKey } from './toolchain.ts';
import type { Gate, ProjectContext, Step, Toolchain } from './toolchain.ts';
import { toolchainsAt } from './index.ts';

const CACHED_NOTE = 'passed before on these files (--no-cache runs it)';
const SIZES_FILE = 'artifact-sizes.json';
/** A step's time limit unless it sets one: generous, only against a hung tool. */
const STEP_TIMEOUT_MS = 30 * 60_000;
/**
 * The runs whose checkout merges a pull request into its base, so the
 * base is `HEAD^1`: a pull request, and a merge queue's group.
 */
const PULL_EVENTS = ['pull_request', 'merge_group'];
const VERSION_TIMEOUT_MS = 60_000;

/** The part of `check` each gate runs in. */
const GATE_PARTS: Readonly<Record<Gate, ToolchainPart>> = {
  format: 'format',
  lint: 'lint',
  build: 'types',
  test: 'tests',
  docs: 'tests',
  coverage: 'tests',
  mutation: 'tests',
  unused: 'rules',
  advisories: 'rules',
  licences: 'rules',
  sources: 'rules',
  artifact: 'artifact',
};

/** Every step of every toolchain of `request.projects`, run and checked; one result each. */
export async function runToolchains(
  root: string,
  request: ToolchainRequest,
): Promise<StepResult[]> {
  const found = request.toolchainsOf ?? toolchainsAt;
  const planned = (
    await Promise.all(
      request.projects.map(async (project) => {
        const dir = join(root, project.path);
        return Promise.all(
          found(dir, project.shape).map(async (toolchain) => ({
            project,
            toolchain,
            context: await withBuildDir(
              projectContext(project, request),
              toolchain,
              dir,
              request.env,
            ),
          })),
        );
      }),
    )
  ).flat();
  if (planned.length === 0) return [];
  const gaps = planned.flatMap(({ project, toolchain, context }) => {
    const missing = missingGates(toolchain, context);
    return missing.length === 0
      ? []
      : [
          {
            name: `${project.name}:${toolchain.id}`,
            code: 1,
            output: `the ${toolchain.id} toolchain has no step for the required gates: ${missing.join(', ')}`,
          },
        ];
  });
  const runs = planned.flatMap(({ project, toolchain, context }) =>
    toolchain
      .steps(context)
      .filter((step) => step.when === 'check' || request.ci)
      .filter((step) => partsOf(step).some((part) => request.include(part)))
      .map((step) => ({ project, toolchain, step })),
  );
  const state = request.cache ? await stateDir(root) : undefined;
  const shared: Shared = {
    root,
    env: request.env,
    state,
    files: state === undefined ? undefined : await filesKey(root),
    sizes: await readSizes(state),
    inputs: new Map(),
  };
  if (shared.files !== undefined)
    await Promise.all(
      planned.map(async ({ project, toolchain }) => {
        if (
          runs.some(
            (run) =>
              run.project === project &&
              run.toolchain === toolchain &&
              run.step.cacheable,
          )
        )
          shared.inputs.set(
            `${project.path}\0${toolchain.id}`,
            await inputsKey(toolchain, join(root, project.path), request.env),
          );
      }),
    );
  const done = new Map<Run, StepResult>();
  await Promise.all(
    lanes(runs).map(async (lane) => {
      for (const run of lane) done.set(run, await runStep(run, shared));
    }),
  );
  await writeSizes(state, shared.sizes);
  return [
    ...gaps,
    ...runs.flatMap((run) => {
      const result = done.get(run);
      return result === undefined ? [] : [result];
    }),
  ];
}

/** The parts of `check` a step belongs to, one per gate it satisfies. */
export function partsOf(step: Step): ToolchainPart[] {
  return [...new Set(step.gates.map((gate) => GATE_PARTS[gate]))];
}

/** `check --fix`: each toolchain's `fixes()` in its projects, one after another. */
export async function fixToolchains(
  root: string,
  request: Pick<ToolchainRequest, 'projects' | 'lint' | 'env' | 'toolchainsOf'>,
): Promise<void> {
  const found = request.toolchainsOf ?? toolchainsAt;
  for (const project of request.projects) {
    const context = projectContext(project, {
      offline: false,
      ci: false,
      lint: request.lint,
    });
    for (const toolchain of found(join(root, project.path), project.shape))
      for (const step of toolchain.fixes(context))
        await exec(step.command, {
          cwd: join(root, project.path),
          env: { ...request.env, ...step.env },
        });
  }
}

/** The context with the toolchain's build directory, for a project with artifacts. */
async function withBuildDir(
  context: ProjectContext,
  toolchain: Toolchain,
  dir: string,
  env: Record<string, string | undefined>,
): Promise<ProjectContext> {
  if (context.artifacts.length === 0 || toolchain.buildDir === undefined)
    return context;
  const built = await toolchain.buildDir(dir, env);
  if (built === undefined) return context;
  // The toolchain may report a resolved path (macOS: /private/var for /var).
  const [real, realBuilt] = await Promise.all([
    realpath(dir),
    resolvedPath(built),
  ]);
  return { ...context, buildDir: relative(real, realBuilt) || '.' };
}

/** `path` with its nearest existing ancestor resolved (symbolic links); the rest may not exist yet. */
async function resolvedPath(path: string): Promise<string> {
  const real = await realpath(path).catch(() => undefined);
  if (real !== undefined) return real;
  const parent = dirname(path);
  return parent === path
    ? path
    : join(await resolvedPath(parent), basename(path));
}

/** The context a project's steps are made for. */
function projectContext(
  project: ProjectConfig,
  request: Pick<ToolchainRequest, 'offline' | 'ci' | 'lint' | 'diffs'>,
): ProjectContext {
  const diff = request.diffs?.get(project.path);
  const [web] = nestedWebDirs([{ ...project, path: '.' }]);
  return {
    path: project.path,
    offline: request.offline,
    ci: request.ci,
    lint: request.lint,
    artifacts: project.artifacts ?? [],
    ...(diff === undefined ? {} : { diff }),
    ...(web === undefined ? {} : { web }),
  };
}

/**
 * Whether a CI run lints at `error` because an agent may have written the
 * pull request, so CI in a `warn` repo catches an agent's warnings.
 * `LOOPFACTORY_AGENT_PR` decides when set: CI's plan job reads every commit
 * of the pull request once, with the full history, and passes its answer
 * to the other jobs (`check --ci-plan`). Without it, a pull request run
 * (or a merge queue's group) reads the commits itself, `HEAD^1..HEAD`;
 * when it cannot see all of them (a shallow clone, no base), it answers
 * yes, as a run that cannot tell lints at `error`. A commit with a `Claude-Session` trailer marks an agent's pull
 * request.
 */
export async function agentPullRequest(
  root: string,
  env: Record<string, string | undefined>,
): Promise<boolean> {
  const decided = env.LOOPFACTORY_AGENT_PR;
  if (decided === 'true' || decided === '1') return true;
  if (decided === 'false' || decided === '0') return false;
  const event = env.GITHUB_EVENT_NAME ?? '';
  if (env.GITHUB_ACTIONS !== 'true' || !PULL_EVENTS.includes(event))
    return false;
  const shallow = await exec(['git', 'rev-parse', '--is-shallow-repository'], {
    cwd: root,
  });
  if (shallow.code !== 0 || shallow.stdout.trim() !== 'false') return true;
  const base = await baseCommit(root, {
    ...env,
    GITHUB_EVENT_NAME: 'pull_request',
  });
  if (base === undefined) return true;
  const log = await exec(
    [
      'git',
      'log',
      '--format=%(trailers:key=Claude-Session,valueonly)',
      `${base}..HEAD`,
    ],
    { cwd: root },
  );
  return log.code !== 0 || log.stdout.trim() !== '';
}

/**
 * The change of a CI run as a diff file per project, paths relative to the
 * project, for the gates that look only at changed code (mutation). The
 * file is named by its content, so a cached step keyed on its command sees
 * another diff as another command. Empty when there is no base.
 */
export async function changeDiffs(
  root: string,
  projects: readonly ProjectConfig[],
  env: Record<string, string | undefined>,
): Promise<Map<string, string>> {
  const diffs = new Map<string, string>();
  const base = await baseCommit(root, env);
  const state = await stateDir(root);
  if (base === undefined || state === undefined) return diffs;
  await mkdir(state, { recursive: true });
  for (const project of projects) {
    const relative = project.path === '.' ? [] : [`--relative=${project.path}`];
    const diff = await exec(['git', 'diff', ...relative, base], {
      cwd: root,
    });
    if (diff.code !== 0)
      throw new Error(`git diff against ${base} failed: ${diff.stderr.trim()}`);
    const id = createHash('sha256').update(diff.stdout).digest('hex');
    const file = join(state, `diff-${id.slice(0, 16)}.diff`);
    await writeFile(file, diff.stdout);
    diffs.set(project.path, file);
  }
  return diffs;
}

/** Runs grouped so that the steps of one lane in one project follow each other. */
function lanes(runs: readonly Run[]): Run[][] {
  const groups = new Map<string, Run[]>();
  const free: Run[][] = [];
  for (const run of runs) {
    const { lane } = run.step;
    if (lane === undefined) {
      free.push([run]);
      continue;
    }
    const key = `${run.project.path}\0${lane}`;
    groups.set(key, [...(groups.get(key) ?? []), run]);
  }
  return [...groups.values(), ...free];
}

/**
 * What a toolchain's cached passes in one project also depend on: the
 * inherited environment it names, the output of its version commands and
 * its tools' (the toolchain in use, whatever selects it), and config files
 * outside git's view. Read once per run.
 */
async function inputsKey(
  toolchain: Toolchain,
  dir: string,
  env: Record<string, string | undefined>,
): Promise<string> {
  const inputs = toolchain.keyInputs;
  if (inputs === undefined) return '';
  const vars = Object.entries(env)
    .filter(([name, value]) => value !== undefined && inputs.env(name))
    .toSorted(([left], [right]) => (left < right ? -1 : 1));
  const commands = [
    ...inputs.commands,
    ...toolchain.tools.map((tool) => tool.versionCommand),
  ];
  const outputs = await Promise.all(
    commands.map(async (command) => {
      const result = await exec(command, {
        cwd: dir,
        env,
        timeoutMs: VERSION_TIMEOUT_MS,
      });
      return [command, result.code, result.stdout, result.stderr];
    }),
  );
  const paths = inputs.files(dir, env);
  const files = await Promise.all(
    paths.map(async (path) => [
      path,
      await readFile(path, 'utf8').catch(() => undefined),
    ]),
  );
  return createHash('sha256')
    .update(JSON.stringify([vars, outputs, files]))
    .digest('hex');
}

async function runStep(run: Run, shared: Shared): Promise<StepResult> {
  const { project, toolchain, step } = run;
  const name = `${project.name}:${step.name}`;
  const dir = join(shared.root, project.path);
  const show = step.showOutput === true ? { showOutput: true } : {};
  const key =
    step.cacheable && shared.files !== undefined
      ? toolKey(
          shared.files,
          `toolchain:${project.path}:${toolchain.id}:${step.name}`,
          [
            stepKey(step),
            shared.inputs.get(`${project.path}\0${toolchain.id}`) ?? '',
          ],
        )
      : undefined;
  if (key !== undefined && shared.state !== undefined) {
    const before = await passedOutput(shared.state, key);
    if (before !== undefined) {
      const sizes = await sizeNotes(step, dir, project.path, shared, true);
      return {
        name,
        code: 0,
        output: before,
        notes: [CACHED_NOTE, ...sizes.notes],
        ...show,
      };
    }
  }
  const result = await exec(step.command, {
    cwd: dir,
    env: { ...shared.env, ...step.env },
    timeoutMs: step.timeoutMs ?? STEP_TIMEOUT_MS,
    processGroup: true,
  });
  const output = `${result.stdout}${result.stderr}`;
  if (result.code !== 0) return { name, code: result.code, output };
  const snapshot = await compareSnapshot(step, dir, result.stdout);
  if (snapshot !== undefined) return { name, code: 1, output: snapshot };
  const sizes = await sizeNotes(step, dir, project.path, shared, false);
  if (sizes.failure !== undefined)
    return { name, code: 1, output: sizes.failure, notes: sizes.notes };
  if (
    key !== undefined &&
    shared.state !== undefined &&
    (await filesKey(shared.root)) === shared.files
  )
    await recordPass(shared.state, key, step.showOutput === true ? output : '');
  return {
    name,
    code: 0,
    output,
    ...(sizes.notes.length === 0 ? {} : { notes: sizes.notes }),
    ...show,
  };
}

/** Undefined when the step has no snapshot or its stdout equals it; else what differs. */
async function compareSnapshot(
  step: Step,
  dir: string,
  stdout: string,
): Promise<string | undefined> {
  if (step.stdoutEquals === undefined) return undefined;
  const expected = await readFile(join(dir, step.stdoutEquals), 'utf8').catch(
    () => undefined,
  );
  if (expected === undefined)
    return `no snapshot ${step.stdoutEquals}: write the output of \`${step.command.join(' ')}\` there and commit it`;
  if (expected.trimEnd() === stdout.trimEnd()) return undefined;
  const want = expected.trimEnd().split('\n');
  const got = stdout.trimEnd().split('\n');
  const wanted = new Set(want);
  const gotten = new Set(got);
  return [
    `the output differs from ${step.stdoutEquals}; when the change is meant, write the new output there:`,
    ...want.filter((line) => !gotten.has(line)).map((line) => `- ${line}`),
    ...got.filter((line) => !wanted.has(line)).map((line) => `+ ${line}`),
  ].join('\n');
}

/**
 * The size of a step's budgeted file and its change since the last run; a
 * failure when it is missing or over budget. A cached pass reads the size
 * only (the file may have been cleaned away meanwhile).
 */
async function sizeNotes(
  step: Step,
  dir: string,
  projectPath: string,
  shared: Shared,
  cached: boolean,
): Promise<{ notes: string[]; failure?: string }> {
  const budget = step.sizeBudget;
  if (budget === undefined) return { notes: [] };
  const info = await stat(join(dir, budget.path)).catch(() => undefined);
  if (info === undefined)
    return cached
      ? { notes: [] }
      : {
          notes: [],
          failure: `${budget.path} was not built: the step passed without writing it`,
        };
  const key =
    projectPath === '.' ? budget.path : `${projectPath}/${budget.path}`;
  const last = shared.sizes.get(key);
  shared.sizes.set(key, info.size);
  const change =
    last === undefined || last === info.size
      ? last === undefined
        ? ''
        : ', unchanged'
      : `, ${info.size > last ? '+' : ''}${(info.size - last).toLocaleString('en')} since the last run`;
  const line = `${budget.path}: ${info.size.toLocaleString('en')} bytes of ${budget.maxBytes.toLocaleString('en')}${change}`;
  if (info.size <= budget.maxBytes) return { notes: [line] };
  return {
    notes: [line],
    failure: `${budget.path} is ${info.size.toLocaleString('en')} bytes, over its budget of ${budget.maxBytes.toLocaleString('en')}`,
  };
}

async function readSizes(
  state: string | undefined,
): Promise<Map<string, number>> {
  if (state === undefined) return new Map();
  const text = await readFile(join(state, SIZES_FILE), 'utf8').catch(
    () => '{}',
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = {};
  }
  return new Map(
    Object.entries(isRecord(parsed) ? parsed : {}).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number',
    ),
  );
}

async function writeSizes(
  state: string | undefined,
  sizes: ReadonlyMap<string, number>,
): Promise<void> {
  if (state === undefined || sizes.size === 0) return;
  await mkdir(state, { recursive: true });
  await writeFile(
    join(state, SIZES_FILE),
    `${JSON.stringify(Object.fromEntries(sizes), undefined, 2)}\n`,
  );
}

export interface ToolchainRequest {
  /** The projects to check: `projects` of `harness.config.ts`, else the root. */
  readonly projects: readonly ProjectConfig[];
  /** The effective lint level (`effectiveLint`). */
  readonly lint: LintLevel;
  /** Whether a part of `check` runs (`--only`). */
  readonly include: (part: ToolchainPart) => boolean;
  readonly cache: boolean;
  readonly ci: boolean;
  readonly offline: boolean;
  /** A diff file of the change per project path, for gates that look only at changed code. */
  readonly diffs?: ReadonlyMap<string, string>;
  readonly env: Record<string, string | undefined>;
  /** The toolchains of a project directory; default: by their marker files and shape. */
  readonly toolchainsOf?: (dir: string, shape?: string) => readonly Toolchain[];
}

/** The parts of `check` a toolchain step can belong to. */
export type ToolchainPart =
  | 'rules'
  | 'lint'
  | 'format'
  | 'types'
  | 'tests'
  | 'artifact';

/** One step's outcome, shaped like a tool result of `check`. */
export interface StepResult {
  readonly name: string;
  readonly code: number;
  readonly output: string;
  readonly notes?: readonly string[];
  /** Print the output of a pass too (a `warn` run's findings). */
  readonly showOutput?: boolean;
}

interface Run {
  readonly project: ProjectConfig;
  readonly toolchain: Toolchain;
  readonly step: Step;
}

interface Shared {
  readonly root: string;
  readonly env: Record<string, string | undefined>;
  readonly state: string | undefined;
  readonly files: string | undefined;
  readonly sizes: Map<string, number>;
  /** `inputsKey` per `<project path>\0<toolchain id>`. */
  readonly inputs: Map<string, string>;
}
