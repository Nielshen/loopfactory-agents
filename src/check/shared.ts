/**
 * What every rule of `loopfactory check` shares: the result shape, running a
 * command, and the file list of a repo.
 */
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ciHost, forgejoBaseBranch } from '../host/ci.ts';

/** The exit code of a command `exec` stopped at its time limit, as `timeout(1)` uses. */
export const TIMED_OUT = 124;
/** A `gh` call that hangs (a prompt, a slow GraphQL lookup) must not hold a command: killed after this long. */
export const GH_TIMEOUT_MS = 30_000;
/** A paginated `gh` call reads page after page: its limit is longer. */
const GH_PAGINATE_TIMEOUT_MS = 300_000;

/**
 * Environment variables that hold the private names list. `check` deletes
 * them before it loads any repo code and only `privateNames()` gets them;
 * `exec` never passes them to a child process.
 *
 * That guards against a leak by accident and is no boundary. The process
 * keeps the environment it started with: on Linux `/proc/self/environ`, and
 * `/proc/<pid>/environ` for a child, still show the values, and `Bun.spawn`
 * without `env` passes them on even after `delete process.env.X`. So a spawn
 * on the check path names its `env`. Code that runs before `check` (a
 * `bunfig.toml` preload, the `check` script itself) sees them too. The
 * default names file under `~/.config/loopfactory/` has no such guard at all:
 * any code that runs as the user can read it.
 */
const PRIVATE_ENV = [
  'LOOPFACTORY_PRIVATE_NAMES',
  'LOOPFACTORY_PRIVATE_NAMES_FILE',
];
/** Forgejo's token: `src/host/forgejo-api.ts` sends it itself, so no child process gets it (`withoutToken`). */
export const FORGEJO_TOKEN = 'FORGEJO_TOKEN';

/**
 * The base of a branch comparison: on a `pull_request` event the merge
 * commit's first parent on GitHub (checked out at depth 2) and the merge base
 * with the target branch on Forgejo, which checks out the pull request's head
 * (full history needed); the merge base with `main` otherwise. `undefined`
 * when there is none.
 */
export async function baseCommit(
  root: string,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  const target = forgejoBaseBranch(env);
  const branches =
    target === undefined
      ? ['origin/main', 'main', 'origin/master', 'master']
      : [`origin/${target}`];
  const candidates =
    env.GITHUB_EVENT_NAME === 'pull_request' && ciHost(env) !== 'forgejo'
      ? [['rev-parse', '--verify', '--quiet', 'HEAD^1']]
      : branches.map((branch) => ['merge-base', 'HEAD', branch]);
  for (const args of candidates) {
    const found = await exec(['git', ...args], { cwd: root });
    if (found.code === 0 && found.stdout.trim() !== '')
      return found.stdout.trim();
  }
  return undefined;
}

/** Tracked files plus untracked ones that git does not ignore, relative to `root`. */
export async function repoFiles(root: string): Promise<string[]> {
  const listed = await exec(
    ['git', 'ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
    },
  );
  if (listed.code !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr.trim()}`);
  const files = listed.stdout.split('\0').filter((file) => file !== '');
  const existing = await Promise.all(
    files.map(async (file) =>
      (await Bun.file(`${root}/${file}`).exists()) ? file : undefined,
    ),
  );
  return [...new Set(existing.filter((file) => file !== undefined))].toSorted();
}

/**
 * A file at a commit; undefined when the commit has no such file. Throws
 * when git cannot tell, as with an object it cannot read.
 */
export async function gitFile(
  root: string,
  commit: string,
  path: string,
): Promise<string | undefined> {
  const shown = await exec(['git', 'show', `${commit}:${path}`], {
    cwd: root,
  });
  if (shown.code === 0) return shown.stdout;
  const listed = await gitOutput(root, [
    'ls-tree',
    '--full-tree',
    '--name-only',
    commit,
    '--',
    path,
  ]);
  if (listed.trim() === '') return undefined;
  throw new Error(`git show failed: ${shown.stderr.trim()}`);
}

/**
 * The paths a git command lists, as they are: without `-z` git quotes and
 * escapes a name with other than ASCII letters. Throws when git fails.
 */
export async function gitPaths(
  root: string,
  [command = '', ...args]: readonly string[],
): Promise<string[]> {
  const listed = await gitOutput(root, [command, '-z', ...args]);
  return listed.split('\0').filter((path) => path !== '');
}

/**
 * What a git command prints; throws when git fails, so that a rule which
 * reads a list of files never takes a failure for an empty list.
 */
export async function gitOutput(
  root: string,
  args: readonly string[],
): Promise<string> {
  const result = await exec(['git', ...args], { cwd: root });
  if (result.code !== 0)
    throw new Error(
      `git ${args[0] ?? ''} failed: ${firstLines(result.stderr) || `exit ${result.code}`}`,
    );
  return result.stdout;
}

/** What went wrong, without the page of usage git prints after it. */
function firstLines(text: string): string {
  return text.trim().split('\n').slice(0, 3).join('\n');
}

/**
 * Runs a command and collects its output; never throws for a non-zero exit.
 * The child gets the environment without the private names list and without
 * Forgejo's token; a `gh` call gets a time limit and no prompt (`execDefaults`).
 *
 * The child writes its output to temporary files, not to pipes: a native
 * tool such as Oxlint or oxfmt, started under Bun, drops what it cannot
 * write at once into a full pipe (64 KiB on macOS) while the parent is busy,
 * and a file never fills.
 */
export async function exec(
  command: readonly string[],
  options: ExecOptions,
): Promise<ExecResult> {
  const { timeoutMs, env } = execDefaults(command, options);
  // A timer of our own, cleared when the command ends, so it never fires
  // later at a process id the system has given to another process.
  const controller = new AbortController();
  const timer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
          controller.abort();
        }, timeoutMs);
  const signal = timeoutMs === undefined ? undefined : controller.signal;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'loopfactory-exec-'));
    const stdoutPath = join(dir, 'stdout');
    const stderrPath = join(dir, 'stderr');
    const group = options.processGroup === true;
    const child = Bun.spawn([...command], {
      ...(signal === undefined || group ? {} : { signal }),
      ...(group ? { detached: true } : {}),
      cwd: options.cwd,
      env: childEnv(env),
      stdin:
        options.stdin === undefined
          ? 'ignore'
          : new TextEncoder().encode(options.stdin),
      stdout: Bun.file(stdoutPath),
      stderr: Bun.file(stderrPath),
    });
    let exited = false;
    const done = child.exited.then(async (code) => {
      exited = true;
      return {
        code,
        stdout: await readOutput(stdoutPath),
        stderr: await readOutput(stderrPath),
      };
    });
    if (signal === undefined) return await done;
    const timedOut = new Promise<ExecResult>((resolve) => {
      signal.addEventListener(
        'abort',
        () => {
          if (group && !exited) killGroup(child.pid);
          resolve({
            code: TIMED_OUT,
            stdout: '',
            stderr: `timed out after ${timeoutMs ?? 0} ms`,
          });
        },
        { once: true },
      );
    });
    return await Promise.race([done, timedOut]);
  } catch (error) {
    return {
      code: 127,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearTimeout(timer);
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  }
}

/** Kills a process group started with `detached`; it may be gone already. */
function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // The group has exited.
  }
}

/**
 * The time limit and environment of a command: a `gh` call gets
 * `ghTimeoutMs` (30 s, 300 s when paginated) unless the caller sets one, and `GH_PROMPT_DISABLED`, so
 * it fails instead of waiting for an answer no one gives.
 */
export function execDefaults(
  command: readonly string[],
  options: ExecOptions,
): { timeoutMs: number | undefined; env: Record<string, string | undefined> } {
  const env = options.env ?? process.env;
  if (command[0] !== 'gh') return { timeoutMs: options.timeoutMs, env };
  return {
    timeoutMs: options.timeoutMs ?? ghTimeoutMs(command.slice(1)),
    env: { ...env, GH_PROMPT_DISABLED: '1' },
  };
}

/** The time limit of a `gh` call with these arguments. */
export function ghTimeoutMs(args: readonly string[]): number {
  return args.includes('--paginate') ? GH_PAGINATE_TIMEOUT_MS : GH_TIMEOUT_MS;
}

/** A child's output file; empty when the child never wrote it. */
async function readOutput(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return '';
  }
}

/** The environment of a child process: without the private names and Forgejo's token. */
export function childEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return withoutToken(withoutPrivateNames(env));
}

/** `env` without Forgejo's token, for a child that may see the private names. */
export function withoutToken(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return { ...env, [FORGEJO_TOKEN]: undefined };
}

export function withoutPrivateNames(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(env).filter(([key]) => !PRIVATE_ENV.includes(key)),
  );
}

/** The absolute path of a package binary, resolved from the harness itself. */
export function toolBin(packageName: string, binName: string): string {
  const manifestPath = Bun.resolveSync(
    `${packageName}/package.json`,
    import.meta.dir,
  );
  const manifest: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const bin = isRecord(manifest) ? manifest.bin : undefined;
  const relative =
    typeof bin === 'string' ? bin : isRecord(bin) ? bin[binName] : undefined;
  if (typeof relative !== 'string')
    throw new Error(`${packageName} has no binary ${binName}`);
  return `${manifestPath.slice(0, -'package.json'.length)}${relative}`;
}

/**
 * The native type-aware lint binary that `oxlint-tsgolint` ships for this
 * platform. Oxlint looks for it from the working directory, where a product
 * may not have it, so `check` passes it in `OXLINT_TSGOLINT_PATH`.
 */
export function tsgolintPath(): string {
  const manifest = Bun.resolveSync(
    'oxlint-tsgolint/package.json',
    import.meta.dir,
  );
  const suffix = process.platform === 'win32' ? '.exe' : '';
  return Bun.resolveSync(
    `@oxlint-tsgolint/${process.platform}-${process.arch}/tsgolint${suffix}`,
    dirname(manifest),
  );
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function passed(
  rule: string,
  notices: readonly string[] = [],
): RuleResult {
  return { rule, findings: [], notices };
}

/** One rule's outcome: findings turn `check` red, notices are printed only. */
export interface RuleResult {
  readonly rule: string;
  readonly findings: readonly Finding[];
  readonly notices: readonly string[];
}

export interface Finding {
  readonly file?: string;
  readonly line?: number;
  readonly message: string;
}

export interface ExecOptions {
  readonly cwd: string;
  readonly env?: Record<string, string | undefined>;
  readonly stdin?: string;
  /** Kills the command after this many milliseconds; it then exits with 124. */
  readonly timeoutMs?: number;
  /**
   * Starts the command in its own process group and kills the whole group
   * at the timeout, so a tool's children (rustc, test binaries) stop too.
   */
  readonly processGroup?: boolean;
}

export interface ExecResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}
