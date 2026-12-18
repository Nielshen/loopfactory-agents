import { afterAll, describe, expect, test } from 'bun:test';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
import { causedByResult, checkCausedBy } from './caused-by.ts';

const made: string[] = [];
afterAll(async () => {
  await Promise.all(
    made.map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function bodyFile(body: string): Promise<Record<string, string>> {
  const dir = await testTempDir('caused-by-');
  made.push(dir);
  const file = join(dir, 'body.md');
  await writeFile(file, body);
  return { LOOPFACTORY_PR_BODY_FILE: file };
}

describe('causedByResult', () => {
  test('passes a body that names its cause', () => {
    expect(causedByResult('## Summary\n\nCaused-by: #12\n').findings).toEqual(
      [],
    );
    expect(causedByResult('Caused-by: #12, #14').findings).toEqual([]);
    expect(causedByResult('Caused-by: unknown').findings).toEqual([]);
  });

  test('fails a body without a valid line', () => {
    for (const body of ['', 'caused by #12', 'Caused-by: the last release'])
      expect(causedByResult(body).findings).toEqual([
        {
          message:
            'a fix PR names the PR that caused the defect: add a line "Caused-by: #<n>" (or "Caused-by: unknown")',
        },
      ]);
  });
});

describe('checkCausedBy', () => {
  test('applies to fix PRs only', async () => {
    const env = await bodyFile('## Summary\n\nno cause line\n');
    const root = tmpdir();
    expect((await checkCausedBy('feat(app): a', root, env)).findings).toEqual(
      [],
    );
    expect(
      (await checkCausedBy('fix(app): a', root, env)).findings,
    ).toHaveLength(1);
    expect(
      (await checkCausedBy('fix: a', root, await bodyFile('Caused-by: #3\n')))
        .findings,
    ).toEqual([]);
  });

  test('skips with a notice without a title', async () => {
    const result = await checkCausedBy(undefined, tmpdir(), {});
    expect(result.findings).toEqual([]);
    expect(result.notices).toEqual(['no pull request title: skipped']);
  });
});
