/**
 * Temp dirs for tests, under `lf-test-` (`./temp-prefixes.ts`). A dir made
 * in a test, or in its `beforeEach`, is removed after that test; one made
 * outside a test (a `beforeAll`, a module top level) when the preload's
 * `afterAll` runs. Both happen when the test fails, as `./test-preload.ts`
 * calls the hooks below from global `afterEach` and `afterAll`.
 *
 * Limit: one flag tells whether a test is running, so the tests of a file
 * must run one after another (no `test.concurrent`), and a test body that
 * outlives its timeout loses its dirs when Bun moves on.
 *
 * Also the run roots the preload makes: `lf-test-run-…`, with the pid of the
 * process that owns it in `OWNER_FILE`.
 */
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testPrefix } from './temp-prefixes.ts';

const RUN_ROOT_PREFIX = testPrefix('run-');
/** Holds the pid of the process that owns a run root. */
export const OWNER_FILE = '.owner-pid';
/** A run root whose owner is gone is removed once its marker is this old. */
const STALE_MS = 3_600_000;

const madeInTest: string[] = [];
const madeInRun: string[] = [];
let inTest = false;

/** A new temp dir `lf-test-<name>…`, removed by the preload. */
export async function testTempDir(name: string): Promise<string> {
  return track(await mkdtemp(join(tmpdir(), testPrefix(name))));
}

/** `testTempDir` for a synchronous caller. */
export function testTempDirSync(name: string): string {
  return track(mkdtempSync(join(tmpdir(), testPrefix(name))));
}

function track(path: string): string {
  (inTest ? madeInTest : madeInRun).push(path);
  return path;
}

/** Global `beforeEach`: dirs made from now on belong to the test. */
export function enterTest(): void {
  inTest = true;
}

/** Global `afterEach`: removes the dirs the test made. */
export async function leaveTest(): Promise<void> {
  inTest = false;
  await removeAll(madeInTest);
}

/** Global `afterAll`: removes the dirs made outside a test. */
export async function leaveRun(): Promise<void> {
  await removeAll(madeInRun);
}

async function removeAll(paths: string[]): Promise<void> {
  const taken = paths.splice(0);
  await Promise.all(
    taken.map((path) => rm(path, { recursive: true, force: true })),
  );
}

/** A new run root in `dir`, owned by this process. */
export function makeRunRoot(dir: string): string {
  const root = mkdtempSync(join(dir, testPrefix('run-')));
  writeFileSync(join(root, OWNER_FILE), String(process.pid));
  return root;
}

/**
 * Removes the run roots in `dir` whose owner marker is older than an hour
 * and whose owner process is gone: what a killed run left. A root without
 * a marker, or one this user may not remove, stays. Returns the removed.
 */
export function sweepRunRoots(
  dir: string,
  options: SweepOptions = {},
): string[] {
  const now = options.now ?? Date.now();
  const alive = options.alive ?? isAlive;
  const removed: string[] = [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return removed;
  }
  for (const name of names) {
    if (!name.startsWith(RUN_ROOT_PREFIX)) continue;
    const root = join(dir, name);
    try {
      const marker = join(root, OWNER_FILE);
      const pid = Number(readFileSync(marker, 'utf8').trim());
      if (!Number.isInteger(pid) || pid <= 0) continue;
      if (now - statSync(marker).mtimeMs < STALE_MS || alive(pid)) continue;
      rmSync(root, { recursive: true, force: true });
      removed.push(root);
    } catch {
      // no marker, or not ours to remove: leave it
    }
  }
  return removed;
}

export interface SweepOptions {
  readonly now?: number;
  readonly alive?: (pid: number) => boolean;
}

/** Whether a process with this pid exists; one of another user counts. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: string }).code === 'EPERM';
  }
}
