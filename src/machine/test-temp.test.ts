import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, readdir, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { exec } from '../check/shared.ts';
import {
  OWNER_FILE,
  makeRunRoot,
  removeTree,
  removeTreeSync,
  sweepRunRoots,
  testTempDir,
} from './test-temp.ts';

/** A nested `bun test` starts in seconds; more under load. */
const SLOW = 60_000;
const HOUR = 3_600_000;
const REPO = join(import.meta.dir, '..', '..');
let made = '';

test('the run has a temp root of its own, and children inherit it', () => {
  expect(basename(tmpdir())).toStartWith('lf-test-run-');
  expect(existsSync(join(tmpdir(), OWNER_FILE))).toBe(true);
  const child = Bun.spawnSync(['sh', '-c', 'printf %s "$TMPDIR"']);
  expect(child.stdout.toString()).toBe(tmpdir());
});

test('a temp dir made in a test exists during it', async () => {
  made = await testTempDir('temp-helper-');
  expect(existsSync(made)).toBe(true);
});

test('and is gone after it', () => {
  expect(made).not.toBe('');
  expect(existsSync(made)).toBe(false);
});

test(
  'a run that leaves a temp dir behind fails and names it',
  async () => {
    const result = await exec(
      [process.execPath, 'test', './src/machine/fixtures/temp-leak.ts'],
      { cwd: REPO, timeoutMs: SLOW },
    );
    expect(result.code).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toContain(
      'tests left 1 temp entries behind: lf-test-leak-',
    );
  },
  SLOW,
);

test(
  'a test that ends while its dir still loses entries leaves nothing behind',
  async () => {
    // Bun's rm stops early when an entry vanishes as it walks; git's detached
    // maintenance deletes its lock in a fresh repo just so (#39 flaked on it).
    const result = await exec(
      [process.execPath, 'test', './src/machine/fixtures/temp-vanish.ts'],
      { cwd: REPO, timeoutMs: SLOW },
    );
    const output = `${result.stdout}${result.stderr}`;
    expect(output).not.toContain('temp entries behind');
    expect(output).not.toContain('still there');
    expect(result.code).toBe(0);
  },
  SLOW,
);

test('removeTree removes a tree and is done with a missing path', async () => {
  const dir = await testTempDir('temp-remove-');
  await mkdir(join(dir, 'a', 'b'), { recursive: true });
  await writeFile(join(dir, 'a', 'b', 'c'), '');
  await removeTree(dir);
  expect(existsSync(dir)).toBe(false);
  await removeTree(dir);
  removeTreeSync(dir);
});

test(
  'an interrupted run removes its root',
  async () => {
    const outer = await testTempDir('temp-interrupt-');
    const child = Bun.spawn(
      [process.execPath, 'test', './src/machine/fixtures/temp-wait.ts'],
      {
        cwd: REPO,
        env: { ...process.env, TMPDIR: outer },
        stdout: 'ignore',
        stderr: 'ignore',
      },
    );
    const roots = async (): Promise<string[]> =>
      (await readdir(outer)).filter((name) => name.startsWith('lf-test-run-'));
    const deadline = Date.now() + SLOW;
    while ((await roots()).length === 0 && Date.now() < deadline)
      await Bun.sleep(50);
    expect(await roots()).toHaveLength(1);
    child.kill('SIGINT');
    await child.exited;
    expect(await roots()).toEqual([]);
  },
  SLOW,
);

describe('sweepRunRoots', () => {
  const NOW = Date.now() + 2 * HOUR;
  const dead = (): boolean => false;

  async function root(
    dir: string,
    name: string,
    pid: string | undefined,
  ): Promise<string> {
    const path = join(dir, name);
    await mkdir(path);
    if (pid !== undefined) await writeFile(join(path, OWNER_FILE), pid);
    return path;
  }

  test('removes an hour-old root whose owner is gone, nothing else', async () => {
    const dir = await testTempDir('temp-sweep-');
    const stale = await root(dir, 'lf-test-run-stale', '4242');
    const alive = await root(dir, 'lf-test-run-alive', '4343');
    await root(dir, 'lf-test-run-unmarked', undefined);
    await root(dir, 'lf-test-run-garbled', 'not a pid');
    await root(dir, 'lf-test-other', '4242');
    const fresh = await root(dir, 'lf-test-run-fresh', '4242');
    const recent = new Date(NOW - HOUR / 2);
    await utimes(join(fresh, OWNER_FILE), recent, recent);

    expect(
      sweepRunRoots(dir, { now: NOW, alive: (pid) => pid === 4343 }),
    ).toEqual([stale]);
    expect((await readdir(dir)).sort()).toEqual([
      'lf-test-other',
      'lf-test-run-alive',
      'lf-test-run-fresh',
      'lf-test-run-garbled',
      'lf-test-run-unmarked',
    ]);
    expect(existsSync(alive)).toBe(true);
  });

  test('a root made by this process is kept: its owner is alive', async () => {
    const dir = await testTempDir('temp-sweep-own-');
    const own = makeRunRoot(dir);
    expect(sweepRunRoots(dir, { now: NOW })).toEqual([]);
    expect(sweepRunRoots(dir, { now: NOW, alive: dead })).toEqual([own]);
  });

  test('a missing dir sweeps nothing', () => {
    expect(sweepRunRoots(join(tmpdir(), 'no-such-dir'))).toEqual([]);
  });
});
