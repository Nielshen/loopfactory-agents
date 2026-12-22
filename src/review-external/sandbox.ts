/**
 * The sandbox for foreign code (plan, section 14; spike
 * `docs/spikes/review-external-sandbox.md`, ADR 0009). Each run is one
 * throwaway container: on macOS Apple's `container` CLI, where every
 * container is its own lightweight virtual machine; on Linux an OCI CLI
 * (`docker` or `podman`) with the same flags.
 *
 * What a run gets: the pinned image, read-only; a tmpfs at `/tmp`; the one
 * work folder at `/work` (read-only unless the run installs dependencies); a
 * fixed environment of literal values, never a variable passed through from
 * the host; no Linux capabilities; capped CPUs and memory; and no network
 * interface besides loopback, unless the run installs dependencies.
 */
import { randomUUID } from 'node:crypto';

/** Bun on Debian slim, pinned by digest (multi-arch index). */
export const SANDBOX_IMAGE =
  'docker.io/oven/bun:1.4.5-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643';

/** Where the work folder appears inside the sandbox. */
const WORK_MOUNT = '/work';

/** The only environment a sandboxed process sees, besides the image's own. */
const SANDBOX_ENV: Readonly<Record<string, string>> = {
  HOME: '/tmp/home',
  BUN_INSTALL_CACHE_DIR: '/tmp/bun-cache',
  CI: '1',
  TZ: 'UTC',
  NO_COLOR: '1',
};

/** Variables the container CLI itself needs on the host; nothing else reaches it. */
const CLI_ENV = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LANG'];

/** Bytes kept from each stream of a run, from the end. */
const OUTPUT_LIMIT = 64 * 1024;

/** The limit of a runtime call that manages containers and runs no foreign code. */
const CLI_TIMEOUT_MS = 30_000;
/** A runtime removes a container in the background: look again this often. */
const REMOVE_ATTEMPTS = 5;
const REMOVE_PAUSE_MS = 500;

const RUNTIME_CLIS = ['container', 'docker', 'podman'];

/**
 * The container CLI for this platform: `LOOPFACTORY_SANDBOX_RUNTIME` when
 * set, else `container` on macOS and `docker` on Linux; `undefined` where
 * none applies.
 */
export function sandboxRuntime(
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): Runtime | undefined {
  const chosen = env.LOOPFACTORY_SANDBOX_RUNTIME;
  if (chosen !== undefined && chosen !== '') {
    if (!RUNTIME_CLIS.includes(chosen)) return undefined;
    return { cli: chosen, kind: chosen === 'container' ? 'apple' : 'oci' };
  }
  if (platform === 'darwin') return { cli: 'container', kind: 'apple' };
  if (platform === 'linux') return { cli: 'docker', kind: 'oci' };
  return undefined;
}

/** Says why the runtime cannot run a sandbox yet, or `undefined` when it can. */
export async function runtimeProblem(
  runtime: Runtime,
): Promise<string | undefined> {
  const probe =
    runtime.kind === 'apple'
      ? [runtime.cli, 'system', 'status']
      : [runtime.cli, 'version'];
  const result = await spawnCli(probe, CLI_TIMEOUT_MS);
  if (result.code === 0) return undefined;
  if (result.code === 127)
    return runtime.kind === 'apple'
      ? "Apple's container CLI is not installed (https://github.com/apple/container/releases)"
      : `${runtime.cli} is not installed`;
  return runtime.kind === 'apple'
    ? 'the container system is not running: `container system start`'
    : `${runtime.cli} cannot run containers: ${lastLine(result.stderr)}`;
}

/**
 * Runs one command in a fresh sandbox and removes the sandbox afterwards.
 * `gone` says whether a run that could write to the work folder has really
 * ended: killing the CLI at a timeout does not prove that its container is
 * gone.
 */
export async function runSandboxed(
  runtime: Runtime,
  run: SandboxRun,
): Promise<SandboxResult> {
  const name = `loopfactory-review-${randomUUID()}`;
  const args = sandboxArgs(runtime, name, run);
  const result = await spawnCli([runtime.cli, ...args], run.timeoutMs, () =>
    spawnCli([runtime.cli, 'kill', name], CLI_TIMEOUT_MS),
  );
  const gone = !run.writable || (await removed(runtime, name));
  return { ...result, command: run.command, gone };
}

/**
 * Removes a container that may still run and asks the runtime for its list:
 * only a list without the name counts as gone. `inspect` would not do, it
 * fails the same way for a missing container and an unreachable daemon.
 */
async function removed(runtime: Runtime, name: string): Promise<boolean> {
  const list =
    runtime.kind === 'apple'
      ? ['list', '--all', '--quiet']
      : ['ps', '--all', '--filter', `name=${name}`, '--format', '{{.Names}}'];
  for (let attempt = 0; attempt < REMOVE_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await Bun.sleep(REMOVE_PAUSE_MS);
    const listed = await spawnCli([runtime.cli, ...list], CLI_TIMEOUT_MS);
    if (listed.code !== 0 || listed.timedOut) continue;
    if (!listed.stdout.includes(name)) return true;
    await spawnCli([runtime.cli, 'rm', '--force', name], CLI_TIMEOUT_MS);
  }
  return false;
}

/**
 * The dependency install, the one run with network, so it must not execute
 * fork code. `--ignore-scripts` is not enough: a `bunfig.toml` can name a
 * file as `install.security.scanner`, which Bun then loads. An empty config
 * of our own replaces the fork's; its other install settings are lost with it.
 */
export function installCommand(lockfile: boolean): string[] {
  return [
    'bun',
    'install',
    '--config=/dev/null',
    '--ignore-scripts',
    ...(lockfile ? ['--frozen-lockfile'] : []),
  ];
}

/** The CLI arguments for one sandboxed run; pure, so a test can read them. */
export function sandboxArgs(
  runtime: Runtime,
  name: string,
  run: SandboxRun,
): string[] {
  if (run.workDir.includes(','))
    throw new Error('the work folder path must not contain a comma');
  const [entrypoint, ...rest] = run.command;
  if (entrypoint === undefined) throw new Error('empty sandbox command');
  const mount = `type=bind,source=${run.workDir},target=${WORK_MOUNT}`;
  return [
    'run',
    '--rm',
    '--name',
    name,
    '--user',
    sandboxUser(runtime),
    '--read-only',
    '--tmpfs',
    '/tmp',
    '--cap-drop',
    'ALL',
    '--cpus',
    '2',
    '--memory',
    '2G',
    ...(run.network ? [] : ['--network', 'none']),
    ...(runtime.kind === 'oci'
      ? ['--security-opt', 'no-new-privileges', '--pids-limit', '512']
      : ['--progress', 'none']),
    ...Object.entries(SANDBOX_ENV).flatMap(([key, value]) => [
      '--env',
      `${key}=${value}`,
    ]),
    '--mount',
    run.writable ? mount : `${mount},readonly`,
    '--workdir',
    WORK_MOUNT,
    '--entrypoint',
    entrypoint,
    run.image ?? SANDBOX_IMAGE,
    ...rest,
  ];
}

/**
 * Apple's `container` maps the shared folder to the host user, so the image's
 * unprivileged user writes there; an OCI runtime binds the host folder as is,
 * so the run takes the host user's ids (never root).
 */
function sandboxUser(runtime: Runtime): string {
  if (runtime.kind === 'apple') return '1000:1000';
  const uid = process.getuid?.() ?? 1000;
  const gid = process.getgid?.() ?? 1000;
  return uid === 0 ? '1000:1000' : `${uid}:${gid}`;
}

/**
 * Runs the container CLI with a minimal host environment, keeps the tail of
 * its output and calls `onTimeout` (then kills the CLI) when it runs too
 * long. A CLI that cannot start yields code 127.
 */
async function spawnCli(
  command: readonly string[],
  timeoutMs: number,
  onTimeout?: () => Promise<unknown>,
): Promise<CliResult> {
  const env = Object.fromEntries(
    CLI_ENV.flatMap((key) => {
      const value = process.env[key];
      return value === undefined ? [] : [[key, value]];
    }),
  );
  try {
    const child = Bun.spawn([...command], {
      env,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void Promise.resolve(onTimeout?.())
        .finally(() => child.kill())
        .catch(() => undefined);
    }, timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      readTail(child.stdout, OUTPUT_LIMIT),
      readTail(child.stderr, OUTPUT_LIMIT),
      child.exited,
    ]);
    clearTimeout(timer);
    return { code, stdout, stderr, timedOut };
  } catch (error) {
    return {
      code: 127,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      timedOut: false,
    };
  }
}

/**
 * Reads a stream to its end but keeps only its last `limit` bytes, so a run
 * that prints without end cannot fill the host's memory.
 */
export async function readTail(
  stream: ReadableStream<Uint8Array>,
  limit: number,
): Promise<string> {
  const chunks: Uint8Array[] = [];
  let kept = 0;
  let dropped = 0;
  for await (const chunk of stream) {
    chunks.push(chunk);
    kept += chunk.length;
    while (kept > limit) {
      const first = chunks[0];
      if (first === undefined) break;
      const excess = kept - limit;
      if (first.length <= excess) {
        chunks.shift();
        kept -= first.length;
        dropped += first.length;
      } else {
        chunks[0] = first.subarray(excess);
        kept -= excess;
        dropped += excess;
      }
    }
  }
  const text = new TextDecoder().decode(Buffer.concat(chunks));
  return dropped === 0 ? text : `[… ${dropped} bytes cut …]\n${text}`;
}

function lastLine(text: string): string {
  return text.trim().split('\n').at(-1) ?? '';
}

export interface Runtime {
  readonly cli: string;
  /** `apple`: Apple's `container` (one VM per container); `oci`: docker or podman. */
  readonly kind: 'apple' | 'oci';
}

export interface SandboxRun {
  /** Absolute host path of the work folder, mounted at `/work`. */
  readonly workDir: string;
  readonly command: readonly string[];
  /** Network on: only for fetching dependencies, with install scripts off. */
  readonly network: boolean;
  /** Mount the work folder writable: only for fetching dependencies. */
  readonly writable: boolean;
  readonly timeoutMs: number;
  /** Defaults to {@link SANDBOX_IMAGE}. */
  readonly image?: string;
}

export interface SandboxResult extends CliResult {
  readonly command: readonly string[];
  /** False when a writable run may still have a live container. */
  readonly gone: boolean;
}

interface CliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}
