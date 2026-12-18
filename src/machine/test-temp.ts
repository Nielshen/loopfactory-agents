/**
 * Temp dirs for tests, under `lf-test-` (`./temp-prefixes.ts`). A dir made
 * in a test, or in its `beforeEach`, is removed after that test; one made
 * outside a test (a `beforeAll`, a module top level) at the end of the run.
 * Both happen when the test fails, as `./test-preload.ts` calls the hooks
 * below from global `afterEach` and `afterAll`.
 */
import { mkdtempSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testPrefix } from './temp-prefixes.ts';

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
