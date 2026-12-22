/**
 * `loopfactory slot` (docs/plan/planning.md, section 8): machine-wide slots,
 * so heavy suites and test runs of every repo on one laptop take turns.
 *
 *   loopfactory slot <heavy | test> [--wait <seconds>] -- <command> [args…]
 *   loopfactory slot status
 *
 * The `heavy` slot is one run at a time and excludes every test run; the
 * `test` slot admits `LOOPFACTORY_TEST_SLOTS` runs at once (default 2) while
 * no heavy run holds its slot. `slot` waits for its slot (at most `--wait`
 * seconds, default without limit), runs the command, frees the slot and exits
 * with the command's code.
 *
 * The lock directory is `slots/` in the user's state directory
 * (`$LOOPFACTORY_STATE_DIR`, else `$XDG_STATE_HOME/loopfactory`, else
 * `~/.local/state/loopfactory`), outside every repo, so a heavy run in one
 * product holds back the others. A holder is a file naming the process and
 * its start time, written to a temp name and renamed into place; a holder
 * whose process has ended (or whose pid now belongs to another process) no
 * longer counts and is removed by the next run that takes a slot, so a killed
 * run frees its slot. Signals to `slot` are passed on to the command, and the
 * slot is freed only when the command has ended.
 *
 * Exit codes: the command's code; 75 the slot stayed busy for `--wait`
 * seconds; 2 usage error, or the lock directory lies inside a repo.
 */
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Io } from './check.ts';
import { isRecord, withoutToken } from './check/shared.ts';
import { repoResolver } from './usage/repo.ts';
import { statePath } from './usage/state.ts';

/** Exit code when the slot stays busy (EX_TEMPFAIL). */
export const BUSY = 75;

const USAGE =
  'usage: loopfactory slot <heavy | test> [--wait <seconds>] -- <command> [args…] | slot status';
const DEFAULT_TEST_SLOTS = 2;
const POLL_MS = 500;
const MUTEX = 'mutex';
const OWNER_FILE = 'owner.json';
const MS_PER_SECOND = 1000;
/** Signals passed on to the command, so the slot is freed only when it ends. */
const FORWARDED: readonly NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
const UNREADABLE: Holder = {
  kind: 'test',
  pid: 0,
  started: undefined,
  cwd: '',
  since: '',
};

export async function slot(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const dir = slotDir(env);
  if (repoResolver().repoOf(dirname(dir)).root !== undefined) {
    io.error(
      `slot: the lock directory ${dir} lies inside a repo; set LOOPFACTORY_STATE_DIR outside every repo`,
    );
    return 2;
  }
  if (args.length === 1 && args[0] === 'status') {
    for (const holder of await holders(dir))
      io.log(
        `${holder.kind}  pid ${holder.pid}  ${holder.cwd}  since ${holder.since}`,
      );
    return 0;
  }
  const options = parseSlotArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const release = await acquireSlot(options.kind, {
    dir,
    cwd,
    pid: process.pid,
    waitMs: options.waitMs,
    testSlots: testSlots(env),
  });
  if (release === undefined) {
    const busy = (await holders(dir)).map(
      (h) => `${h.kind} pid ${h.pid} in ${h.cwd}`,
    );
    io.error(`slot: ${options.kind} slot busy (${busy.join('; ')})`);
    return BUSY;
  }
  const child = Bun.spawn([...options.command], {
    cwd,
    env: withoutToken(env),
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  const forward = (signal: NodeJS.Signals): void => {
    child.kill(signal);
  };
  for (const signal of FORWARDED) process.on(signal, forward);
  try {
    return await child.exited;
  } finally {
    for (const signal of FORWARDED) process.off(signal, forward);
    await release();
  }
}

/** `slots/` beside the usage counts, in the user's state directory. */
export function slotDir(env: Record<string, string | undefined>): string {
  return join(dirname(statePath(env)), 'slots');
}

/**
 * Takes a slot of `kind` for process `pid`, waiting up to `waitMs`; the
 * function that frees it, or undefined when the slot stayed busy.
 */
export async function acquireSlot(
  kind: SlotKind,
  request: SlotRequest,
): Promise<(() => Promise<void>) | undefined> {
  const deadline = Date.now() + request.waitMs;
  await mkdir(request.dir, { recursive: true });
  const owner: Owner = { pid: request.pid, started: startTime(request.pid) };
  for (;;) {
    const file = await tryAcquire(kind, request, owner);
    if (file !== undefined)
      return async () => {
        await rm(file, { force: true });
      };
    if (Date.now() >= deadline) return undefined;
    await Bun.sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
  }
}

/**
 * The live holders. Only reads: a holder of an ended process is left for
 * the next `acquireSlot`, which removes it under the mutex.
 */
export async function holders(dir: string): Promise<Holder[]> {
  return (await readHolders(dir))
    .filter((entry) => entry.live)
    .map((entry) => entry.holder);
}

async function tryAcquire(
  kind: SlotKind,
  request: SlotRequest,
  owner: Owner,
): Promise<string | undefined> {
  const mutex = join(request.dir, MUTEX);
  const token = await lockMutex(mutex, owner);
  if (token === undefined) return undefined;
  try {
    const current: Holder[] = [];
    for (const entry of await readHolders(request.dir)) {
      if (entry.live) current.push(entry.holder);
      else await rm(entry.path, { force: true });
    }
    if (!admits(kind, current, request.testSlots)) return undefined;
    const holder: Holder = {
      kind,
      pid: owner.pid,
      started: owner.started,
      cwd: request.cwd,
      since: new Date().toISOString(),
    };
    const name = `${kind}-${owner.pid}-${crypto.randomUUID()}`;
    const file = join(request.dir, `${name}.json`);
    const temporary = join(request.dir, `${name}.tmp`);
    await writeFile(temporary, JSON.stringify(holder));
    await rename(temporary, file);
    return file;
  } finally {
    await unlockMutex(mutex, token);
  }
}

async function readHolders(dir: string): Promise<HolderEntry[]> {
  const names = await readdir(dir).catch(() => []);
  const found: HolderEntry[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const path = join(dir, name);
    const text = await readFile(path, 'utf8').catch(() => undefined);
    if (text === undefined) continue;
    const holder = parseHolder(text);
    if (holder === undefined) {
      found.push({ path, live: false, holder: UNREADABLE });
      continue;
    }
    found.push({ path, live: alive(holder), holder });
  }
  return found;
}

function admits(
  kind: SlotKind,
  current: readonly Holder[],
  slots: number,
): boolean {
  if (current.some((holder) => holder.kind === 'heavy')) return false;
  if (kind === 'heavy') return current.length === 0;
  return current.filter((holder) => holder.kind === 'test').length < slots;
}

/**
 * The mutex is a folder made complete under a temp name and renamed into
 * place: `rename` onto an existing, non-empty folder fails, so exactly one
 * process holds it, and its owner file is there from the first moment. The
 * token, or undefined when another process holds it.
 */
async function lockMutex(
  path: string,
  owner: Owner,
): Promise<string | undefined> {
  const token = crypto.randomUUID();
  const temporary = `${path}.${token}`;
  await mkdir(temporary);
  await writeFile(
    join(temporary, OWNER_FILE),
    JSON.stringify({ ...owner, token }),
  );
  try {
    await rename(temporary, path);
    return token;
  } catch {
    await rm(temporary, { recursive: true, force: true });
    await breakStaleMutex(path);
    return undefined;
  }
}

/**
 * Removes a mutex whose owner ended. It is renamed away first and checked
 * again, so a fresh mutex that replaced the stale one in between is put back
 * instead of removed.
 */
async function breakStaleMutex(path: string): Promise<void> {
  const seen = await mutexOwner(path);
  if (seen === undefined || alive(seen)) return;
  const aside = `${path}.stale.${crypto.randomUUID()}`;
  const moved = await rename(path, aside).then(
    () => true,
    () => false,
  );
  if (!moved) return;
  const taken = await mutexOwner(aside);
  if (taken?.token === seen.token) {
    await rm(aside, { recursive: true, force: true });
    return;
  }
  await rename(aside, path).catch(() =>
    rm(aside, { recursive: true, force: true }),
  );
}

async function unlockMutex(path: string, token: string): Promise<void> {
  const owner = await mutexOwner(path);
  if (owner?.token === token) await rm(path, { recursive: true, force: true });
}

async function mutexOwner(path: string): Promise<MutexOwner | undefined> {
  const text = await readFile(join(path, OWNER_FILE), 'utf8').catch(
    () => undefined,
  );
  if (text === undefined) return undefined;
  const data = parseJson(text);
  if (!isRecord(data)) return undefined;
  const { pid, started, token } = data;
  if (typeof pid !== 'number' || typeof token !== 'string') return undefined;
  return {
    pid,
    started: typeof started === 'string' ? started : undefined,
    token,
  };
}

/** Running, and the same process: a reused pid has another start time. */
function alive(owner: Owner): boolean {
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EPERM'))
      return false;
  }
  return owner.started === undefined || startTime(owner.pid) === owner.started;
}

/** The start time `ps` reports for a process; undefined when it cannot tell. */
function startTime(pid: number): string | undefined {
  const result = Bun.spawnSync(['ps', '-o', 'lstart=', '-p', String(pid)], {
    env: withoutToken(process.env),
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const text = result.stdout.toString().trim();
  return result.exitCode === 0 && text !== '' ? text : undefined;
}

function parseHolder(text: string): Holder | undefined {
  const data = parseJson(text);
  if (!isRecord(data)) return undefined;
  const { kind, pid, started, cwd, since } = data;
  if (
    (kind !== 'heavy' && kind !== 'test') ||
    typeof pid !== 'number' ||
    (started !== undefined && typeof started !== 'string') ||
    typeof cwd !== 'string' ||
    typeof since !== 'string'
  )
    return undefined;
  return { kind, pid, started, cwd, since };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parseSlotArgs(args: readonly string[]): SlotOptions | undefined {
  const separator = args.indexOf('--');
  if (separator === -1) return undefined;
  const [kind, ...flags] = args.slice(0, separator);
  const command = args.slice(separator + 1);
  if (!isKind(kind) || command.length === 0) return undefined;
  if (flags.length === 0)
    return { kind, waitMs: Number.POSITIVE_INFINITY, command };
  const [flag, value] = flags;
  const seconds = Number(value);
  if (flags.length !== 2 || flag !== '--wait' || !(seconds >= 0))
    return undefined;
  return { kind, waitMs: seconds * MS_PER_SECOND, command };
}

function isKind(value: string | undefined): value is SlotKind {
  return value === 'heavy' || value === 'test';
}

function testSlots(env: Record<string, string | undefined>): number {
  const value = Number(env.LOOPFACTORY_TEST_SLOTS);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_TEST_SLOTS;
}

export interface SlotRequest {
  readonly dir: string;
  readonly cwd: string;
  readonly pid: number;
  readonly waitMs: number;
  readonly testSlots: number;
}

interface SlotOptions {
  readonly kind: SlotKind;
  readonly waitMs: number;
  readonly command: readonly string[];
}

interface MutexOwner extends Owner {
  readonly token: string;
}

interface HolderEntry {
  readonly path: string;
  readonly live: boolean;
  readonly holder: Holder;
}

export interface Holder extends Owner {
  readonly kind: SlotKind;
  readonly cwd: string;
  readonly since: string;
}

export type SlotKind = 'heavy' | 'test';

interface Owner {
  readonly pid: number;
  /** `ps` start time; tells a reused pid from the process that took the slot. */
  readonly started: string | undefined;
}
