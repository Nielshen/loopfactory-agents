import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  filesKey,
  passedBefore,
  recordPass,
  stateDir,
  timingsFile,
  toolKey,
} from './result-cache.ts';
import { exec } from './shared.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function git(root: string, ...args: string[]): Promise<void> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
}

async function repo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-result-cache-'));
  made.push(root);
  await git(root, 'init', '-q', '-b', 'main');
  await writeFile(join(root, '.gitignore'), 'ignored/\n');
  await writeFile(join(root, 'a.ts'), 'a\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

describe('filesKey', () => {
  test('changes with every edit git sees, and only then', async () => {
    const root = await repo();
    const first = await filesKey(root);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(await filesKey(root)).toBe(first);

    await writeFile(join(root, 'a.ts'), 'edited\n');
    const edited = await filesKey(root);
    expect(edited).not.toBe(first);

    await git(root, 'add', 'a.ts');
    expect(await filesKey(root)).toBe(edited);

    await writeFile(join(root, 'new.ts'), 'new\n');
    const untracked = await filesKey(root);
    expect(untracked).not.toBe(edited);

    await rm(join(root, 'new.ts'));
    await writeFile(join(root, 'a.ts'), 'a\n');
    expect(await filesKey(root)).toBe(first);
  });

  test('an ignored file does not count, and a commit with the same files keeps the key', async () => {
    const root = await repo();
    const first = await filesKey(root);
    await exec(['mkdir', '-p', join(root, 'ignored')], { cwd: root });
    await writeFile(join(root, 'ignored', 'x'), 'x\n');
    expect(await filesKey(root)).toBe(first);
    await git(root, 'commit', '-q', '--allow-empty', '-m', 'empty');
    expect(await filesKey(root)).toBe(first);
  });

  test('undefined outside git', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-result-cache-none-'));
    made.push(dir);
    expect(await filesKey(dir)).toBeUndefined();
    expect(await stateDir(dir)).toBeUndefined();
  });
});

describe('passes', () => {
  test('a recorded pass is found under its key only, in the git directory', async () => {
    const root = await repo();
    const state = await stateDir(root);
    expect(state).toBe(join(await realGitDir(root), 'loopfactory'));
    if (state === undefined) return;
    const files = (await filesKey(root)) ?? '';
    const key = toolKey(files, 'tests', ['--parallel']);
    expect(key).not.toBe(
      toolKey(files, 'tests', ['--parallel', '--shard=1/2']),
    );
    expect(key).not.toBe(toolKey(files, 'types', ['--parallel']));
    expect(await passedBefore(state, key)).toBe(false);
    await recordPass(state, key);
    expect(await passedBefore(state, key)).toBe(true);
    expect(await readdir(join(state, 'check-cache'))).toEqual([key]);
  });
});

describe('timingsFile', () => {
  test('lies in the git directory, and a file Bun cannot read is removed', async () => {
    const root = await repo();
    const file = await timingsFile(root);
    expect(file).toBe(
      join(await realGitDir(root), 'loopfactory', 'test-timings.json'),
    );
    if (file === undefined) return;
    await writeFile(file, '{"version":1,"files":{"a.test.ts":5}}');
    expect(await timingsFile(root)).toBe(file);
    expect((await stat(file)).isFile()).toBe(true);
    for (const broken of ['{"version":1,"fil', '{}']) {
      await writeFile(file, broken);
      await timingsFile(root);
      expect(await stat(file).catch(() => undefined)).toBeUndefined();
    }
  });
});

async function realGitDir(root: string): Promise<string> {
  const found = await exec(
    ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
    { cwd: root },
  );
  return found.stdout.trim();
}
