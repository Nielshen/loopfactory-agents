/**
 * `loopfactory slot` (docs/plan/planning.md, section 8): machine-wide slots,
 * so heavy suites and test runs of every repo on one laptop take turns.
 *
 *   loopfactory slot <heavy | test> [--wait <seconds>] [--max <minutes>] -- <command> [args…]
 *   loopfactory slot status
 *
 * The `heavy` slot is one run at a time and excludes every test run; the
 * `test` slot admits `LOOPFACTORY_TEST_SLOTS` runs at once (default 2) while
 * no heavy run holds its slot. `slot` waits for its slot (at most `--wait`
 * seconds, default without limit), runs the command, frees the slot and exits
 * with the command's code. Waiting runs get their turn in the order they came.
 * `--max` ends a command that hangs, with everything it started, so that it
 * cannot hold back the others.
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
 * seconds; 124 the command was ended after `--max` minutes; 2 usage error, or the lock directory lies inside a repo.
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
/** Exit code when `--max` ended the command, as `timeout` has it. */
const ENDED = 124;

const USAGE =
  'usage: loopfactory slot <heavy | test> [--wait <seconds>] [--max <minutes>] -- <command> [args…] | slot status';
const DEFAULT_TEST_SLOTS = 2;
const POLL_MS = 500;
const MUTEX = 'mutex';
const OWNER_FILE = 'owner.json';
const MS_PER_SECOND = 1000;
const MS_PER_MINUTE = 60_000;
/** How long a command may take to end after SIGTERM. */
const GRACE_MS = 10_000;
const QUEUE = 'queue';
/** A day: a longer timer would overflow and end the command at once. */
const MAX_MINUTES = 24 * 60;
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
  const { maxMs } = options;
  // With a limit the command leads a process group, so all of it can be ended.
  const child = Bun.spawn([...options.command], {
    cwd,
    env: withoutToken(env),
    stdio: ['inherit', 'inherit', 'inherit'],
    detached: maxMs !== undefined,
  });
  const forward = (signal: NodeJS.Signals): void => {
    if (maxMs === undefined) child.kill(signal);
    else killGroup(child.pid, signal);
  };
  for (const signal of FORWARDED) process.on(signal, forward);
  try {
    if (maxMs === undefined || (await endsWithin(child.exited, maxMs)))
      return await child.exited;
    io.error(`slot: ended after ${maxMs / MS_PER_MINUTE} minutes (--max)`);
    // Listed first: what a dead parent leaves behind no longer leads back here.
    const groups = groupsUnder(child.pid);
    for (const group of groups) killGroup(group, 'SIGTERM');
    await endsWithin(child.exited, GRACE_MS);
    for (const group of groups) killGroup(group, 'SIGKILL');
    await child.exited;
    return ENDED;
  } finally {
    for (const signal of FORWARDED) process.off(signal, forward);
    await release();
  }
}

/** Whether the command ended by itself within `ms`. */
async function endsWithin(
  exited: Promise<number>,
  ms: number,
): Promise<boolean> {
  let timer: Timer | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => {
      resolve(false);
    }, ms);
  });
  const ended = await Promise.race([exited.then(() => true), late]);
  clearTimeout(timer);
  return ended;
}

/** The process groups of `pid` and all it started; a step of `check` leads its own. */
function groupsUnder(pid: number): number[] {
  const listed = Bun.spawnSync(['ps', '-A', '-o', 'pid=,ppid=,pgid='], {
    env: withoutToken(process.env),
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const rows = listed.stdout
    .toString()
    .split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number));
  const family = new Set([pid]);
  const groups = new Set([pid]);
  // A set also visits what is added on the way.
  for (const parent of family)
    for (const [child = 0, above, group = 0] of rows)
      if (above === parent && group > 1) {
        family.add(child);
        groups.add(group);
      }
  return [...groups];
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // The whole group has ended.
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
  const ticket = await takeTicket(request.dir, owner);
  try {
    for (;;) {
      const file = (await isNext(ticket))
        ? await tryAcquire(kind, request, owner)
        : undefined;
      if (file !== undefined)
        return async () => {
          await rm(file, { force: true });
        };
      if (Date.now() >= deadline) return undefined;
      await Bun.sleep(Math.min(POLL_MS, Math.max(0, deadline - Date.now())));
    }
  } finally {
    await rm(ticket, { force: true });
  }
}

/** A place in the queue: a file whose name sorts by the time of arrival. */
async function takeTicket(dir: string, owner: Owner): Promise<string> {
  const queue = join(dir, QUEUE);
  await mkdir(queue, { recursive: true });
  const name = `${Date.now()}-${crypto.randomUUID()}.json`;
  const temporary = join(queue, `${name}.tmp`);
  await writeFile(temporary, JSON.stringify(owner));
  await rename(temporary, join(queue, name));
  return join(queue, name);
}

/** Whether nobody alive came earlier; the tickets of ended runs are removed. */
async function isNext(ticket: string): Promise<boolean> {
  const queue = dirname(ticket);
  const names = (await readdir(queue))
    .filter((name) => name.endsWith('.json'))
    .toSorted();
  for (const name of names) {
    const path = join(queue, name);
    if (path === ticket) return true;
    const text = await readFile(path, 'utf8').catch(() => undefined);
    // Gone since the listing: its run has its slot or gave up.
    if (text === undefined) continue;
    const owner = parseOwner(text);
    if (owner !== undefined && alive(owner)) return false;
    await rm(path, { force: true });
  }
  return true;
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

function parseOwner(text: string): Owner | undefined {
  const data = parseJson(text);
  if (!isRecord(data) || typeof data.pid !== 'number') return undefined;
  const { pid, started } = data;
  return { pid, started: typeof started === 'string' ? started : undefined };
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
  let waitMs = Number.POSITIVE_INFINITY;
  let maxMs: number | undefined;
  for (let index = 0; index < flags.length; index += 2) {
    const value = Number(flags[index + 1] ?? Number.NaN);
    if (flags[index] === '--wait' && value >= 0) waitMs = value * MS_PER_SECOND;
    else if (flags[index] === '--max' && value > 0 && value <= MAX_MINUTES)
      maxMs = value * MS_PER_MINUTE;
    else return undefined;
  }
  return { kind, waitMs, maxMs, command };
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
  readonly maxMs: number | undefined;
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
