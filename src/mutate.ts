/**
 * `loopfactory mutate` (docs/plan/build/step-13-quality-tools.md): mutation
 * testing of the files a product lists, without a mutation framework. For
 * every target it makes one small change at a time (`src/mutate/mutants.ts`),
 * runs the target's tests, and counts the mutant `killed` (the tests fail),
 * `timeout` (they hang; counts as killed) or `survived` (they pass). The
 * original text is always written back, also on an error or an interrupt.
 *
 *   loopfactory mutate [--file <source>] [--changed [--base <ref>]] [--dry-run] [--report <path>]
 *
 * The targets come from the `mutation` section of `harness.config.ts`:
 *
 *   mutation: {
 *     command: ['bun', 'test', '--bail'],          // optional; test paths are appended
 *     targets: { 'src/rules.ts': { tests: ['src/rules.test.ts'], minimumScore: 80 } },
 *   }
 *
 * `--changed` mutates only the targets whose file or listed tests changed
 * against the merge base with `--base` (default `origin/main`); with none
 * changed it runs nothing and exits 0, so a pipeline can call it on every
 * change and pay only when a listed file moved. Before mutating, every target
 * must be unchanged in the working tree and its tests must pass on the
 * original; a mutant's tests get ten times that clean run's time. The score
 * is (killed + timeout) / total in percent, one decimal, rounded down; the
 * report is JSON (default `coverage/mutation.json`).
 *
 * The test command runs in a process group of its own, killed as a whole on
 * a timeout. One run at a time per working tree: a lock in the git folder
 * (`loopfactory-mutate.lock`, with the holder's pid) refuses a second one.
 * If loopfactory itself is killed without a chance to clean up (SIGKILL, out
 * of memory), the mutant of that moment stays on disk; every target was
 * clean in git before the run, so `git restore <file>` brings it back, and
 * the lock of a dead pid is taken over by the next run.
 *
 * Exit codes: 0 every file at or above its minimum; 1 a file below it; 2
 * usage error, unusable targets, a changed file, a failing clean run, a run
 * already in progress or another error. `--dry-run` lists the mutants and
 * runs nothing.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { Subprocess } from 'bun';
import type { Io } from './check.ts';
import { isRecord, withoutToken } from './check/shared.ts';
import { configSection } from './harness-config.ts';
import { applyMutant, mutantsOf } from './mutate/mutants.ts';
import type { Mutant, MutantKind } from './mutate/mutants.ts';
import { changedPaths, gitIn, repoTop, resolveBase } from './quality/git.ts';
import type { Env } from './quality/git.ts';
import { normalizePath, percent, tenthsOfPercent } from './ratchet.ts';

export const DEFAULT_REPORT_PATH = 'coverage/mutation.json';
/** A mutant's tests get this many times the clean run's time. */
export const TIMEOUT_FACTOR = 10;
/** The least time a mutant's tests get, against noise on fast suites. */
export const MINIMUM_TIMEOUT_MS = 10_000;
/** The time the clean run of a file's tests gets. */
const CLEAN_RUN_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_COMMAND = ['bun', 'test', '--bail'];
const USAGE =
  'usage: loopfactory mutate [--file <source>] [--changed [--base <ref>]] [--dry-run] [--report <path>]';
const LOCK_FILE = 'loopfactory-mutate.lock';
const SIGNALS = [
  ['SIGINT', 130],
  ['SIGTERM', 143],
  ['SIGHUP', 129],
] as const;

export async function mutate(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  let options: MutationOptions;
  try {
    options = parseOptions(args);
  } catch (error) {
    io.error(`mutate: ${errorText(error)}`);
    io.error(USAGE);
    return 2;
  }
  try {
    const git = gitIn(await repoTop(gitIn(cwd, env)), env);
    const root = git.cwd;
    const section = await configSection(root, 'mutation');
    if (options.changedBase !== undefined) {
      const base = await resolveBase(git, options.changedBase);
      options = {
        ...options,
        changed: await changedPaths(git, base, false, []),
      };
    }
    const lock = resolve(
      root,
      (await git.run(['rev-parse', '--git-path', LOCK_FILE])).trim(),
    );
    return await withRestore(root, lock, io, async (deps) => {
      const run = await runMutation(section, options, {
        ...deps,
        isUnchanged: async (path) =>
          (await git.run(['status', '--porcelain', '--', path])).trim() === '',
        runTests: (paths, timeoutMs) =>
          runTestCommand(commandOf(section), paths, timeoutMs, root, env),
      });
      for (const line of run.stdout) io.log(line);
      for (const line of run.stderr) io.error(line);
      if (run.report !== undefined) io.log(`report: ${options.reportPath}`);
      return run.exitCode;
    });
  } catch (error) {
    io.error(`mutate: ${errorText(error)}`);
    return 2;
  }
}

/** The options of the command line; throws a `MutationInputError`. */
export function parseOptions(args: readonly string[]): MutationOptions {
  let values: ReturnType<typeof parseMutateArgs>['values'];
  try {
    ({ values } = parseMutateArgs(args));
  } catch (error) {
    throw new MutationInputError(errorText(error), { cause: error });
  }
  if (values.base !== undefined && values.changed !== true)
    throw new MutationInputError('--base needs --changed');
  return {
    file: values.file,
    changedBase:
      values.changed === true ? (values.base ?? 'origin/main') : undefined,
    changed: undefined,
    dryRun: values['dry-run'] ?? false,
    reportPath: values.report ?? DEFAULT_REPORT_PATH,
  };
}

function parseMutateArgs(args: readonly string[]) {
  return parseArgs({
    args: args[0] === '--' ? args.slice(1) : [...args],
    options: {
      file: { type: 'string' },
      changed: { type: 'boolean' },
      base: { type: 'string' },
      'dry-run': { type: 'boolean' },
      report: { type: 'string' },
    },
    strict: true,
    allowPositionals: false,
  });
}

/**
 * Mutates the selected targets one mutant at a time and scores them. A
 * target always gets its original text back before this returns or throws.
 */
export async function runMutation(
  section: unknown,
  options: MutationOptions,
  deps: MutationDeps,
): Promise<MutationRun> {
  const stdout: string[] = [];
  const stop = (error: unknown): MutationRun => {
    if (!(error instanceof MutationInputError)) throw error;
    return {
      exitCode: 2,
      stdout,
      stderr: [`mutate: ${error.message}`],
      report: undefined,
    };
  };
  let targets: MutationTargets;
  let selected: string[];
  try {
    targets = parseTargets(section);
    selected = selectTargets(targets, options);
  } catch (error) {
    return stop(error);
  }
  if (selected.length === 0) {
    stdout.push('mutate: no listed file changed; nothing to mutate');
    return { exitCode: 0, stdout, stderr: [], report: undefined };
  }
  const originals = new Map<string, string>();
  const mutants = new Map<string, Mutant[]>();
  try {
    for (const file of selected) {
      const text = await deps.readSource(file);
      originals.set(file, text);
      mutants.set(file, mutantsOf(file, text));
    }
  } catch (error) {
    return stop(new MutationInputError(errorText(error), { cause: error }));
  }
  if (options.dryRun) {
    for (const file of selected) {
      const list = mutants.get(file) ?? [];
      stdout.push(`${file}: ${String(list.length)} mutants`);
      for (const mutant of list)
        stdout.push(
          `  ${mutant.id} ${mutant.original} → ${shown(mutant.replacement)}`,
        );
    }
    return { exitCode: 0, stdout, stderr: [], report: undefined };
  }
  let timeouts: Map<string, number>;
  try {
    timeouts = await cleanRuns(selected, targets, deps);
  } catch (error) {
    return stop(error);
  }
  const report: MutationReport = { files: {}, survivors: [] };
  let failing = false;
  for (const file of selected) {
    const target = targets.get(file);
    if (target === undefined) continue;
    const counts = await mutateFile(
      file,
      originals.get(file) ?? '',
      mutants.get(file) ?? [],
      target.tests,
      timeouts.get(file) ?? MINIMUM_TIMEOUT_MS,
      deps,
      report,
      stdout,
    );
    const tenths = scoreTenths(counts);
    report.files[file] = { ...counts, score: tenths / 10 };
    const ok = tenths >= target.minimumScore;
    if (!ok) failing = true;
    stdout.push(
      `${ok ? 'ok  ' : 'FAIL'} ${file}: ${percent(tenths)} (killed ${String(counts.killed)}, timeout ${String(counts.timeout)}, survived ${String(counts.survived)} of ${String(counts.total)}; minimum ${percent(target.minimumScore)})`,
    );
  }
  await deps.writeReport(
    options.reportPath,
    `${JSON.stringify(report, undefined, 2)}\n`,
  );
  return failing
    ? {
        exitCode: 1,
        stdout,
        stderr: ['mutate: a file is below its minimum score'],
        report,
      }
    : { exitCode: 0, stdout, stderr: [], report };
}

/**
 * The targets of the `mutation` section. Throws a `MutationInputError` unless
 * every file has a non-empty list of test paths and a minimum score from 0
 * to 100 with at most one decimal.
 */
export function parseTargets(section: unknown): MutationTargets {
  const targets = isRecord(section) ? section.targets : undefined;
  if (!isRecord(targets))
    throw new MutationInputError(
      'harness.config.ts needs mutation.targets: { "<source>": { tests: ["<test path>"], minimumScore: <percent> } }',
    );
  const parsed: MutationTargets = new Map();
  for (const [path, value] of Object.entries(targets)) {
    const tests = isRecord(value) ? value.tests : undefined;
    if (
      !Array.isArray(tests) ||
      tests.length === 0 ||
      !tests.every((test) => typeof test === 'string' && test !== '')
    )
      throw new MutationInputError(
        `the tests of ${path} must be a non-empty list of paths`,
      );
    const minimum = tenthsOfPercent(
      isRecord(value) ? value.minimumScore : undefined,
    );
    if (minimum === undefined)
      throw new MutationInputError(
        `the minimum score of ${path} must be a percent from 0 to 100 with at most one decimal`,
      );
    parsed.set(normalizePath(path), {
      tests: tests.map((test) => normalizePath(String(test))),
      minimumScore: minimum,
    });
  }
  if (parsed.size === 0)
    throw new MutationInputError('mutation.targets names no file');
  return parsed;
}

/** Score in tenths of a percent, rounded down; 1000 with no mutant. */
export function scoreTenths(score: Omit<FileScore, 'score'>): number {
  if (score.total === 0) return 1000;
  return Math.floor(((score.killed + score.timeout) * 1000) / score.total);
}

/** `--file`, else the changed targets with `--changed`, else all of them. */
function selectTargets(
  targets: MutationTargets,
  options: MutationOptions,
): string[] {
  if (options.file !== undefined) {
    const file = normalizePath(options.file);
    if (!targets.has(file))
      throw new MutationInputError(`${file} is not a mutation target`);
    return [file];
  }
  const { changed } = options;
  if (changed === undefined) return [...targets.keys()];
  return [...targets].flatMap(([file, target]) =>
    [file, ...target.tests].some((path) =>
      changed.some(
        (change) => change === path || change.startsWith(`${path}/`),
      ),
    )
      ? [file]
      : [],
  );
}

/** Checks every target is unchanged and passes; returns each mutant's time limit. */
async function cleanRuns(
  selected: readonly string[],
  targets: MutationTargets,
  deps: MutationDeps,
): Promise<Map<string, number>> {
  for (const file of selected)
    if (!(await deps.isUnchanged(file)))
      throw new MutationInputError(
        `${file} has uncommitted changes; commit them before mutating it`,
      );
  const timeouts = new Map<string, number>();
  for (const file of selected) {
    const tests = targets.get(file)?.tests ?? [];
    const started = deps.now();
    const outcome = await deps.runTests(tests, CLEAN_RUN_TIMEOUT_MS);
    const elapsed = deps.now() - started;
    if (outcome !== 'passed')
      throw new MutationInputError(
        `the tests of ${file} do not pass on the original (${outcome}): ${tests.join(' ')}`,
      );
    timeouts.set(
      file,
      Math.max(MINIMUM_TIMEOUT_MS, Math.ceil(elapsed * TIMEOUT_FACTOR)),
    );
  }
  return timeouts;
}

async function mutateFile(
  file: string,
  original: string,
  list: readonly Mutant[],
  tests: readonly string[],
  timeoutMs: number,
  deps: MutationDeps,
  report: MutationReport,
  stdout: string[],
): Promise<Omit<FileScore, 'score'>> {
  const counts = { total: list.length, killed: 0, timeout: 0, survived: 0 };
  deps.progress(
    `${file}: ${String(list.length)} mutants, ${String(timeoutMs)} ms each at most`,
  );
  for (const [index, mutant] of list.entries()) {
    let outcome: TestOutcome;
    try {
      await deps.writeSource(file, applyMutant(original, mutant));
      outcome = await deps.runTests(tests, timeoutMs);
    } finally {
      await deps.writeSource(file, original);
    }
    const status = statusOf(outcome);
    counts[status] += 1;
    deps.progress(
      `  [${String(index + 1)}/${String(list.length)}] ${mutant.id} ${status}`,
    );
    if (status !== 'survived') continue;
    report.survivors.push({
      id: mutant.id,
      file,
      line: mutant.line,
      column: mutant.column,
      kind: mutant.kind,
      original: mutant.original,
      replacement: mutant.replacement,
    });
    stdout.push(
      `${file}:${String(mutant.line)}:${String(mutant.column)} ${mutant.original} → ${shown(mutant.replacement)}`,
    );
  }
  return counts;
}

function statusOf(outcome: TestOutcome): MutantStatus {
  if (outcome === 'failed') return 'killed';
  return outcome === 'timeout' ? 'timeout' : 'survived';
}

function shown(text: string): string {
  return text === '' ? '(removed)' : text;
}

/**
 * Runs `run` with file access that remembers every original text, and
 * writes them back when it ends and on an interrupt.
 */
async function withRestore(
  root: string,
  lock: string,
  io: Io,
  run: (deps: FileDeps) => Promise<number>,
): Promise<number> {
  takeLock(lock);
  const originals = new Map<string, string>();
  const restore = (): void => {
    if (running !== undefined) killGroup(running);
    for (const [path, text] of originals) {
      const absolute = resolve(root, path);
      if (!existsSync(absolute) || readFileSync(absolute, 'utf8') !== text)
        writeFileSync(absolute, text);
    }
    releaseLock(lock);
  };
  const handlers = SIGNALS.map(([signal, code]) => {
    const handler = (): void => {
      restore();
      io.error(`mutate: ${signal}, the target files are restored`);
      process.exit(code);
    };
    process.on(signal, handler);
    return [signal, handler] as const;
  });
  try {
    return await run({
      readSource: async (path) => {
        const text = await readFile(resolve(root, path), 'utf8');
        if (!originals.has(path)) originals.set(path, text);
        return text;
      },
      writeSource: (path, text) => writeFile(resolve(root, path), text),
      writeReport: async (path, text) => {
        const absolute = resolve(root, path);
        await mkdir(dirname(absolute), { recursive: true });
        await writeFile(absolute, text);
      },
      now: () => performance.now(),
      progress: (line) => io.error(line),
    });
  } finally {
    restore();
    for (const [signal, handler] of handlers) process.off(signal, handler);
  }
}

function commandOf(section: unknown): string[] {
  const command = isRecord(section) ? section.command : undefined;
  if (command === undefined) return DEFAULT_COMMAND;
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    !command.every((part) => typeof part === 'string' && part !== '')
  )
    throw new MutationInputError(
      'mutation.command must be a non-empty list of strings',
    );
  return command.map(String);
}

/** Takes the run lock; throws when a live process holds it. A dead holder's lock is taken over. */
function takeLock(lock: string): void {
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx' });
    return;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST'))
      throw error;
  }
  const holder = Number(readFileSync(lock, 'utf8').trim());
  if (Number.isInteger(holder) && holder > 0 && isAlive(holder))
    throw new MutationInputError(
      `another mutate run (pid ${String(holder)}) is working in this tree; wait for it, or delete ${lock} if it is gone`,
    );
  writeFileSync(lock, String(process.pid));
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && 'code' in error && error.code === 'EPERM';
  }
}

function releaseLock(lock: string): void {
  if (
    existsSync(lock) &&
    readFileSync(lock, 'utf8').trim() === String(process.pid)
  )
    rmSync(lock, { force: true });
}

/** The running test command, killed on an interrupt. */
let running: Subprocess | undefined;

/** The test command with the test paths appended, from the repo root, killed on timeout. */
async function runTestCommand(
  command: readonly string[],
  testPaths: readonly string[],
  timeoutMs: number,
  root: string,
  env: Env,
): Promise<TestOutcome> {
  const proc = Bun.spawn([...command, ...testPaths], {
    cwd: root,
    env: withoutToken(env),
    detached: true,
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  });
  running = proc;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>((done) => {
    timer = setTimeout(() => {
      done('timeout');
    }, timeoutMs);
  });
  try {
    const outcome = await Promise.race([
      proc.exited.then((code): TestOutcome =>
        code === 0 ? 'passed' : 'failed',
      ),
      timeout,
    ]);
    if (outcome === 'timeout') {
      killGroup(proc);
      await proc.exited;
    }
    return outcome;
  } finally {
    clearTimeout(timer);
    running = undefined;
  }
}

/** Kills the test command and everything it started: it leads a process group of its own. */
function killGroup(proc: Subprocess): void {
  try {
    process.kill(-proc.pid, 'SIGKILL');
  } catch {
    proc.kill('SIGKILL');
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Unusable targets or arguments, a changed file or a failing clean run. */
export class MutationInputError extends Error {}

type MutantStatus = 'killed' | 'timeout' | 'survived';

/** Per source file, in the order of the config: its tests and its minimum in tenths of a percent. */
export type MutationTargets = Map<string, MutationTarget>;

interface MutationTarget {
  readonly tests: readonly string[];
  readonly minimumScore: number;
}

export interface MutationOptions {
  /** Only this source file; undefined for all. */
  readonly file: string | undefined;
  /** The base `--changed` compares with; undefined without `--changed`. */
  readonly changedBase: string | undefined;
  /** The changed paths; only targets among them, or whose tests are, run. Undefined for all. */
  readonly changed: readonly string[] | undefined;
  readonly dryRun: boolean;
  readonly reportPath: string;
}

export interface MutationDeps extends FileDeps {
  /** Whether the file has no uncommitted change in git. */
  readonly isUnchanged: (path: string) => Promise<boolean>;
  readonly runTests: (
    testPaths: readonly string[],
    timeoutMs: number,
  ) => Promise<TestOutcome>;
}

export type TestOutcome = 'passed' | 'failed' | 'timeout';

interface FileDeps {
  readonly readSource: (path: string) => Promise<string>;
  readonly writeSource: (path: string, text: string) => Promise<void>;
  readonly writeReport: (path: string, text: string) => Promise<void>;
  /** Milliseconds, for timing the clean run. */
  readonly now: () => number;
  /** Progress output, apart from the result lines. */
  readonly progress: (line: string) => void;
}

export interface MutationRun {
  readonly exitCode: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
  /** Undefined on a dry run or when the run stopped before mutating. */
  readonly report: MutationReport | undefined;
}

interface MutationReport {
  readonly files: Record<string, FileScore>;
  readonly survivors: Survivor[];
}

interface Survivor {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly kind: MutantKind;
  readonly original: string;
  readonly replacement: string;
}

export interface FileScore {
  readonly total: number;
  readonly killed: number;
  readonly timeout: number;
  readonly survived: number;
  /** (killed + timeout) / total in percent, one decimal, rounded down. */
  readonly score: number;
}
