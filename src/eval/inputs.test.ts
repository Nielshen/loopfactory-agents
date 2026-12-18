import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { exec } from '../check/shared.ts';
import { dirtyInputs, runInputs } from './inputs.ts';

async function git(root: string, ...args: string[]): Promise<void> {
  const result = await exec(
    ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd: root },
  );
  if (result.code !== 0) throw new Error(result.stderr);
}

async function put(root: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

/** A repo with one committed runner file and a case that does not run the CLI. */
async function runnerRepo(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-inputs-'));
  await git(root, 'init', '-q', '-b', 'main');
  await put(root, 'evals/lib/run.ts', 'export {};\n');
  await put(root, 'evals/cases/one/case.yaml', 'name: one\n');
  await put(root, 'src/a.ts', 'export {};\n');
  await git(root, 'add', '.');
  await git(root, 'commit', '-q', '-m', 'init');
  return root;
}

describe('dirtyInputs', () => {
  test('is empty for a clean tree and ignores files outside the inputs', async () => {
    const root = await runnerRepo();
    await put(root, 'src/a.ts', 'export const late = 1;\n');
    expect(await dirtyInputs(root, await runInputs(root, 'one'))).toEqual([]);
  });

  test('names changed and untracked inputs, test files aside', async () => {
    const root = await runnerRepo();
    await put(root, 'evals/lib/run.ts', 'export { };\n');
    await put(root, 'evals/lib/new.ts', 'export {};\n');
    await put(root, 'evals/lib/new.test.ts', 'export {};\n');
    expect(await dirtyInputs(root, await runInputs(root, 'one'))).toEqual([
      'evals/lib/new.ts',
      'evals/lib/run.ts',
    ]);
  });

  test('counts the tool guards, which every run with the plugin loads', async () => {
    const root = await runnerRepo();
    await put(root, 'hooks/guards/secret-guard.ts', 'export {};\n');
    expect(await dirtyInputs(root, await runInputs(root, 'one'))).toEqual([
      'hooks/guards/secret-guard.ts',
    ]);
  });
});
