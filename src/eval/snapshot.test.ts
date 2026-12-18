import { afterAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import { snapshot } from './snapshot.ts';
import { WORKTREE, atCommit } from './targets.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map(async (dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

async function temp(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `lf-test-${prefix}`));
  made.push(dir);
  return dir;
}

describe('snapshot', () => {
  test('copies the listed paths at a commit or from the working tree, never ignored files', async () => {
    const root = await temp('snapshot-');
    await git(root, 'init', '-q', '-b', 'main');
    await put(root, '.gitignore', 'skills/x/secret.txt\n');
    await put(root, 'skills/x/SKILL.md', 'committed\n');
    await put(root, 'src/other.ts', 'not copied\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'init');
    const head = await git(root, 'rev-parse', 'HEAD');
    await put(root, 'skills/x/SKILL.md', 'edited\n');
    await put(root, 'skills/y/SKILL.md', 'untracked\n');
    await put(root, 'skills/x/secret.txt', 'ignored\n');

    const atHead = await temp('snap-head-');
    await snapshot(root, atCommit(head), ['skills', 'agents'], atHead);
    expect(await Bun.file(join(atHead, 'skills/x/SKILL.md')).text()).toBe(
      'committed\n',
    );
    expect(await readdir(join(atHead, 'skills'))).toEqual(['x']);

    const now = await temp('snap-now-');
    await snapshot(root, WORKTREE, ['skills'], now);
    expect(await Bun.file(join(now, 'skills/x/SKILL.md')).text()).toBe(
      'edited\n',
    );
    expect(await Bun.file(join(now, 'skills/y/SKILL.md')).exists()).toBe(true);
    expect(await Bun.file(join(now, 'skills/x/secret.txt')).exists()).toBe(
      false,
    );
    expect(await Bun.file(join(now, 'src/other.ts')).exists()).toBe(false);
  });
});
