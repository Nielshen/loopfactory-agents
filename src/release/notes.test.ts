import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import { previousTag, releaseNotes } from './notes.ts';
import { sha256 } from './tree.ts';

async function git(root: string, ...args: string[]): Promise<string> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

async function commit(root: string, path: string, subject: string) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), `${subject}\n`);
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', subject);
}

describe('releaseNotes', () => {
  test('lists the commits per area since the previous v tag', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lf-test-release-notes-'));
    await git(root, 'init', '-q', '-b', 'main');
    await commit(root, 'src/old.ts', 'feat(old): before the first tag');
    await git(root, 'tag', 'v0.1.0');
    await commit(root, 'src/a.ts', 'feat(a): new verb');
    await commit(root, 'docs/x.md', 'docs: only prose');
    await git(root, 'tag', 'not-a-release');
    await commit(root, '.github/workflows/r.yml', 'ci: release workflow');
    await commit(root, 'bin/tool', 'fix(bin): entry point');
    await git(root, 'tag', 'v0.2.0');

    expect(await previousTag(root, 'v0.2.0')).toBe('v0.1.0');
    expect(await previousTag(root, 'v0.1.0')).toBeUndefined();

    const notes = await releaseNotes({
      root,
      tag: 'v0.2.0',
      repo: 'octo/harness',
      treeList: 'list\n',
    });
    expect(notes).toStartWith('Changes since v0.1.0');
    expect(notes).toMatch(
      /### bin\/\n\n- fix\(bin\): entry point \([0-9a-f]+\)/,
    );
    expect(notes).toMatch(
      /### src\/\n\n- feat\(a\): new verb \([0-9a-f]+\)\n\n/,
    );
    expect(notes).toContain('### hooks/\n\nNo changes.');
    expect(notes).toMatch(
      /### \.github\/workflows\/\n\n- ci: release workflow/,
    );
    expect(notes).not.toContain('only prose');
    expect(notes).not.toContain('before the first tag');
    expect(notes).toContain(sha256('list\n'));
    expect(notes).toContain(
      'gh attestation verify plugin-tree.sha256 --repo octo/harness',
    );
    expect(notes).toContain('/plugin marketplace add octo/harness#v0.2.0');

    const first = await releaseNotes({
      root,
      tag: 'v0.1.0',
      repo: 'octo/harness',
      treeList: '',
    });
    expect(first).toContain('the first release');
    expect(first).toContain('- feat(old): before the first tag');
  });
});
