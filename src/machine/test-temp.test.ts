import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { exec } from '../check/shared.ts';
import { testTempDir } from './test-temp.ts';

/** A nested `bun test` starts in seconds; more under load. */
const SLOW = 60_000;
const REPO = join(import.meta.dir, '..', '..');
let made = '';

test('the run has a temp root of its own, and children inherit it', () => {
  expect(basename(tmpdir())).toStartWith('lf-test-run-');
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
      'tests left 1 temp dir(s) behind: lf-test-leak-',
    );
  },
  SLOW,
);
