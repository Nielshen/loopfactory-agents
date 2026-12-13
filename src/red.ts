/**
 * `loopfactory red` (docs/plan/tdd-loop.md, section 7, step 2): runs a task's new tests before any
 * implementation exists. Each must fail, and fail on an assertion; a test
 * that passes, is skipped, cannot be imported, does not compile or times out
 * is rejected. The result is appended to `docs/specs/<slug>.red.jsonl` and
 * printed as Markdown for the PR.
 *
 *   loopfactory red --spec <slug> --task <T#> [--timeout <ms>] <test file>...
 *
 * Tests run under Bun (`bun test`, JUnit report) in UTC with `CI=true`, like
 * `check`; with a `tsconfig.json`, `tsc --noEmit` runs beside them and a type
 * error in a test file rejects that file.
 *
 * Exit codes: 0 every test red for the right reason; 1 rejected; 2 usage error.
 */
import { mkdtemp, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import type { Io } from './check.ts';
import { exec, toolBin, withoutPrivateNames } from './check/shared.ts';
import { classify, normalize, withoutPaths } from './red/classify.ts';
import type { RunnerOutput } from './red/classify.ts';
import { appendRedRecord, formatForPr, toRecord } from './red/record.ts';
import { snapshotFile, supportFiles } from './red/support.ts';

const USAGE =
  'usage: loopfactory red --spec <slug> --task <T#> [--timeout <ms>] <test file>...';
const DEFAULT_TEST_TIMEOUT_MS = 5000;
/** The whole run stops here, so a hang ends as a timeout instead of blocking the loop. */
const RUN_LIMIT_MS = 600_000;

export async function red(
  args: readonly string[],
  io: Io,
  root = process.cwd(),
  env: Env = process.env,
): Promise<number> {
  const options = parseRedArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const files = options.files.map((file) =>
    normalize(relative(root, join(root, file))),
  );
  const outside = files.find((file) => file.startsWith('../') || file === '..');
  if (outside !== undefined) {
    io.error(`red: ${outside} is outside the repo`);
    return 2;
  }
  const missing = await firstMissing(root, files);
  if (missing !== undefined) {
    io.error(`red: no such test file: ${missing}`);
    return 2;
  }
  const support = new Map(
    await Promise.all(
      files.map(
        async (file) => [file, await supportFiles(root, file)] as const,
      ),
    ),
  );
  const bound = [...new Set([...files, ...[...support.values()].flat()])];
  const before = await blobs(root, bound);
  const snapshotDirs = await missingDirs(
    root,
    files.map((file) => dirname(snapshotFile(file))),
  );
  const output = await runTests(root, files, options.timeoutMs, env);
  await removeEmpty(root, snapshotDirs);
  const after = await blobs(root, bound);
  const moved = bound.find((file) => before.get(file) !== after.get(file));
  if (moved !== undefined) {
    io.error(
      `red: ${moved} changed while the tests ran; nothing recorded, run red again`,
    );
    return 1;
  }
  const result = classify(output);
  const record = toRecord(
    {
      task: options.task,
      commit: await head(root),
      runner: `bun ${Bun.version}`,
    },
    result,
    before,
    support,
  );
  const path = await appendRedRecord(root, options.spec, record);
  io.log(formatForPr(record));
  io.log('');
  io.log(`recorded in ${path}`);
  if (result.verdict === 'red') return 0;
  io.error(
    'red: rejected; every new test must fail on an assertion before any implementation exists',
  );
  return 1;
}

export function parseRedArgs(args: readonly string[]): RedOptions | undefined {
  let spec: string | undefined;
  let task: string | undefined;
  let timeoutMs = DEFAULT_TEST_TIMEOUT_MS;
  const files: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const value = args[index + 1];
    if (arg === '--spec' && value !== undefined) spec = value;
    else if (arg === '--task' && value !== undefined) task = value;
    else if (
      arg === '--timeout' &&
      value !== undefined &&
      /^\d+$/.test(value) &&
      Number(value) > 0
    )
      timeoutMs = Number(value);
    else if (arg.startsWith('-')) return undefined;
    else {
      files.push(arg);
      continue;
    }
    index += 1;
  }
  if (spec === undefined || !/^[a-z0-9][a-z0-9-]*$/.test(spec))
    return undefined;
  if (task === undefined || !/^T\d+$/.test(task)) return undefined;
  if (files.length === 0) return undefined;
  return { spec, task, timeoutMs, files };
}

/** Runs Bun's tests with a JUnit report, and the type checker beside them. */
async function runTests(
  root: string,
  files: readonly string[],
  timeoutMs: number,
  env: Env,
): Promise<RunnerOutput> {
  const dir = await mkdtemp(join(tmpdir(), 'loopfactory-red-'));
  const report = join(dir, 'junit.xml');
  try {
    const [run, tsc] = await Promise.all([
      spawn(
        [
          process.execPath,
          'test',
          '--reporter=junit',
          `--reporter-outfile=${report}`,
          `--timeout=${timeoutMs}`,
          ...files.map((file) => `./${file}`),
        ],
        root,
        { ...env, TZ: 'UTC', CI: 'true' },
      ),
      typeCheck(root, env),
    ]);
    const junitFile = Bun.file(report);
    const paths = { roots: [root, await realpath(root)], home: homedir() };
    const clean = (text: string): string => withoutPaths(text, paths);
    return {
      files,
      junit: (await junitFile.exists())
        ? clean(await junitFile.text())
        : undefined,
      stderr: clean(`${run.stdout}${run.stderr}`),
      tsc: tsc === undefined ? undefined : clean(tsc),
      timedOut: run.timedOut,
      exitCode: run.exitCode,
      signal: run.signal,
      runLimitMs: RUN_LIMIT_MS,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** `tsc --noEmit --listFiles` output when the repo has a `tsconfig.json`. */
async function typeCheck(root: string, env: Env): Promise<string | undefined> {
  if (!(await Bun.file(join(root, 'tsconfig.json')).exists())) return undefined;
  const result = await exec(
    [
      process.execPath,
      toolBin('typescript', 'tsc'),
      '--noEmit',
      '--pretty',
      'false',
      '--listFiles',
    ],
    {
      cwd: root,
      env,
    },
  );
  return `${result.stdout}${result.stderr}`;
}

async function spawn(
  command: readonly string[],
  cwd: string,
  env: Env,
): Promise<SpawnResult> {
  const child = Bun.spawn([...command], {
    cwd,
    env: withoutPrivateNames(env),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: RUN_LIMIT_MS,
    killSignal: 'SIGKILL',
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const signal = String(child.signalCode ?? '');
  return {
    stdout,
    stderr,
    exitCode,
    signal,
    timedOut: child.signalCode === 'SIGKILL',
  };
}

async function firstMissing(
  root: string,
  files: readonly string[],
): Promise<string | undefined> {
  const exists = await Promise.all(
    files.map(async (file) => Bun.file(join(root, file)).exists()),
  );
  return files.find((_, index) => exists[index] !== true);
}

async function head(root: string): Promise<string> {
  const result = await exec(
    ['git', 'rev-parse', '--verify', '--quiet', 'HEAD'],
    { cwd: root },
  );
  return result.code === 0 ? result.stdout.trim() : '';
}

/** The git blob id of each file as it is on disk; `''` for a file that does not exist. */
async function blobs(
  root: string,
  files: readonly string[],
): Promise<Map<string, string>> {
  const exists = await Promise.all(
    files.map(async (file) => Bun.file(join(root, file)).exists()),
  );
  const present = files.filter((_, index) => exists[index] === true);
  const result =
    present.length === 0
      ? undefined
      : await exec(['git', 'hash-object', '--', ...present], { cwd: root });
  const ids = result?.code === 0 ? result.stdout.trim().split('\n') : [];
  const found = new Map(present.map((file, index) => [file, ids[index] ?? '']));
  return new Map(files.map((file) => [file, found.get(file) ?? '']));
}

/** The directories of this list that do not exist yet. */
async function missingDirs(
  root: string,
  dirs: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(dirs)];
  const exists = await Promise.all(
    unique.map(async (dir) =>
      stat(join(root, dir)).then(
        () => true,
        () => false,
      ),
    ),
  );
  return unique.filter((_, index) => exists[index] !== true);
}

/** Removes the snapshot directories the run left behind empty (Bun creates them under `CI=true`). */
async function removeEmpty(
  root: string,
  dirs: readonly string[],
): Promise<void> {
  await Promise.all(
    dirs.map(async (dir) => rmdir(join(root, dir)).catch(() => undefined)),
  );
}

type Env = Record<string, string | undefined>;

interface RedOptions {
  readonly spec: string;
  readonly task: string;
  readonly timeoutMs: number;
  readonly files: readonly string[];
}

interface SpawnResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
  readonly signal: string;
  readonly timedOut: boolean;
}
