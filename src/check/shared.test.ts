import { describe, expect, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import {
  GH_TIMEOUT_MS,
  TIMED_OUT,
  exec,
  execDefaults,
  ghTimeoutMs,
  isRecord,
  toolBin,
} from './shared.ts';

/** Blocks the event loop, as `check` does while other rules parse their results. */
function busy(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Spin: a parent that does not read its pipes for a while.
  }
}

describe('exec', () => {
  test('stops a command at its time limit with exit 124', async () => {
    const started = Date.now();
    const result = await exec(['sleep', '10'], { cwd: '.', timeoutMs: 200 });
    expect(result.code).toBe(TIMED_OUT);
    expect(result.stderr).toBe('timed out after 200 ms');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  test('gives every gh call a time limit and no prompt', async () => {
    expect(execDefaults(['gh', 'pr', 'view'], { cwd: '.', env: {} })).toEqual({
      timeoutMs: GH_TIMEOUT_MS,
      env: { GH_PROMPT_DISABLED: '1' },
    });
    expect(GH_TIMEOUT_MS).toBe(30_000);
    expect(ghTimeoutMs(['pr', 'view'])).toBe(30_000);
    expect(ghTimeoutMs(['api', 'graphql', '--paginate'])).toBe(300_000);
    expect(
      execDefaults(['gh', 'api', 'x', '--paginate'], { cwd: '.', env: {} })
        .timeoutMs,
    ).toBe(300_000);
    expect(
      execDefaults(['gh', 'api', 'x'], { cwd: '.', env: {}, timeoutMs: 5 })
        .timeoutMs,
    ).toBe(5);
    expect(execDefaults(['git', 'status'], { cwd: '.', env: {} })).toEqual({
      timeoutMs: undefined,
      env: {},
    });
    const dir = await testTempDir('exec-gh-');
    await writeFile(
      join(dir, 'gh'),
      '#!/bin/sh\necho "$GH_PROMPT_DISABLED"\n',
      {
        mode: 0o755,
      },
    );
    const result = await exec(['gh'], {
      cwd: '.',
      env: { PATH: `${dir}:${process.env.PATH ?? ''}` },
    });
    expect(result.stdout.trim()).toBe('1');
  });

  test('never passes the private names list to a child process', async () => {
    const env = {
      PATH: process.env.PATH,
      LOOPFACTORY_PRIVATE_NAMES: 'secret name',
      LOOPFACTORY_PRIVATE_NAMES_FILE: '/tmp/names.txt',
      OTHER: 'kept',
    };
    const result = await exec(['sh', '-c', 'env'], { cwd: '.', env });
    expect(result.stdout).not.toContain('LOOPFACTORY_PRIVATE_NAMES');
    expect(result.stdout).toContain('OTHER=kept');
  });

  test('reads the whole output of Oxlint above 64 KiB while the parent is busy', async () => {
    const dir = await testTempDir('exec-');
    const files = 100;
    const perFile = 50;
    await Promise.all(
      Array.from({ length: files }, (_, index) =>
        writeFile(join(dir, `f${index}.js`), 'debugger;\n'.repeat(perFile)),
      ),
    );
    const pending = exec(
      [
        process.execPath,
        toolBin('oxlint', 'oxlint'),
        '--format=json',
        '-A',
        'all',
        '-D',
        'no-debugger',
        '.',
      ],
      { cwd: dir },
    );
    busy(2000);
    const result = await pending;
    expect(result.stdout.length).toBeGreaterThan(64 * 1024);
    const parsed: unknown = JSON.parse(result.stdout);
    const diagnostics = isRecord(parsed) ? parsed.diagnostics : undefined;
    expect(Array.isArray(diagnostics) ? diagnostics.length : 0).toBe(
      files * perFile,
    );
  }, 30_000);

  test('reports a missing temporary directory instead of throwing', async () => {
    const saved = process.env.TMPDIR;
    process.env.TMPDIR = join(tmpdir(), 'no-such-dir', 'deeper');
    try {
      const result = await exec(['true'], { cwd: '.' });
      expect(result.code).toBe(127);
    } finally {
      if (saved === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = saved;
    }
  });

  test('reports a command that cannot start instead of throwing', async () => {
    const result = await exec(['./does-not-exist'], { cwd: '.' });
    expect(result.code).not.toBe(0);
  });
});
