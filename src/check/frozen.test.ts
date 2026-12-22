import { describe, expect, test } from 'bun:test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { checkFrozen } from './frozen.ts';
import { exec } from './shared.ts';

async function git(root: string, ...args: string[]): Promise<void> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
}

/** A repo whose `main` holds one frozen suite and one other file, on a feature branch. */
async function repo(): Promise<string> {
  const root = await testTempDir('frozen-');
  await git(root, 'init', '-q', '-b', 'main');
  await mkdir(join(root, 'acceptance'));
  await writeFile(join(root, 'acceptance', 'first.spec.ts'), 'test one\n');
  await writeFile(join(root, 'app.ts'), 'app\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  await git(root, 'switch', '-q', '-c', 'feat/x');
  return root;
}

describe('checkFrozen', () => {
  test('passes without a notice when no frozen file changed', async () => {
    const root = await repo();
    await writeFile(join(root, 'app.ts'), 'changed\n');
    await writeFile(
      join(root, 'acceptance', 'second.spec.ts'),
      'a new suite\n',
    );
    const result = await checkFrozen(root, {});
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual([]);
  });

  test('names every changed or deleted frozen file in a notice, never a finding', async () => {
    const root = await repo();
    await writeFile(join(root, 'acceptance', 'first.spec.ts'), 'edited\n');
    await git(root, 'commit', '-q', '-am', 'edit');
    const edited = await checkFrozen(root, {});
    expect(edited.findings).toEqual([]);
    expect(edited.notices).toHaveLength(1);
    expect(edited.notices.join('\n')).toContain('acceptance/first.spec.ts');
    await rm(join(root, 'acceptance', 'first.spec.ts'));
    const deleted = await checkFrozen(root, {});
    expect(deleted.notices).toHaveLength(1);
    expect(deleted.notices.join('\n')).toContain('acceptance/first.spec.ts');
  });

  test('names a file with other letters as it is', async () => {
    const root = await repo();
    await git(root, 'switch', '-q', 'main');
    await writeFile(join(root, 'acceptance', 'prüf.spec.ts'), 'one\n');
    await git(root, 'add', '.');
    await git(root, 'commit', '-q', '-m', 'suite');
    await git(root, 'switch', '-q', '-c', 'feat/y');
    await writeFile(join(root, 'acceptance', 'prüf.spec.ts'), 'two\n');
    expect((await checkFrozen(root, {})).notices.join('\n')).toContain(
      'acceptance/prüf.spec.ts',
    );
  });

  test('skips with a notice when there is no base to compare with', async () => {
    const root = await testTempDir('frozen-');
    await git(root, 'init', '-q', '-b', 'trunk');
    const result = await checkFrozen(root, {});
    expect(result.notices).toHaveLength(1);
    expect(result.notices.join('\n')).toContain('skipped');
  });
});
