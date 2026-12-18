import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import { sha256, treeList } from './tree.ts';

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function put(
  root: string,
  path: string,
  content: string | Uint8Array,
): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

describe('treeList', () => {
  test('lists every committed file in sha256sum format, sorted by byte', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-release-tree-'));
    await git(root, 'init', '-q', '-b', 'main');
    const binary = new Uint8Array([0, 10, 255, 10, 13, 0]);
    await put(root, 'b.txt', 'bee\n');
    await put(root, 'Z.txt', 'upper\n');
    await put(root, 'dir/a.bin', binary);
    await put(root, 'with space.md', '');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'init');
    await put(root, 'b.txt', 'changed after the commit\n');
    await put(root, 'untracked.txt', 'not in the tree\n');

    const list = await treeList(root, 'HEAD');
    expect(list).toBe(
      [
        `${sha256('upper\n')}  Z.txt`,
        `${sha256('bee\n')}  b.txt`,
        `${sha256(binary)}  dir/a.bin`,
        `${sha256('')}  with space.md`,
        '',
      ].join('\n'),
    );

    await git(root, 'checkout', '-q', '--', 'b.txt');
    await writeFile(join(root, 'tree.sha256'), list);
    const tool =
      Bun.which('sha256sum') === null ? ['shasum', '-a', '256'] : ['sha256sum'];
    const checked = await exec([...tool, '-c', 'tree.sha256'], { cwd: root });
    expect(checked.code).toBe(0);
  });

  test('fails on a ref that does not exist', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-release-tree-'));
    await git(root, 'init', '-q', '-b', 'main');
    expect(
      await treeList(root, 'v9.9.9').catch((error: unknown) => String(error)),
    ).toContain('git ls-tree v9.9.9 failed');
  });
});
