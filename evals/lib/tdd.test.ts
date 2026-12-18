/** The test-driven loop graders on a tiny workspace: no model, no runner. */
import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { blobOf, hiddenTestsFail, redRecords } from './tdd.ts';

const HIDDEN = `import { expect, test } from 'bun:test';
import { double } from '../src/double.ts';
test('doubles', () => expect(double(2)).toBe(4));
`;

async function workspace(body: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lf-test-tdd-grader-'));
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'src', 'double.ts'), body);
  await writeFile(join(dir, 'package.json'), '{"type":"module"}');
  return dir;
}

describe('tdd graders', () => {
  test('hidden tests run against a copy of src', async () => {
    const right = await workspace(
      'export const double = (n: number) => n * 2;',
    );
    expect(hiddenTestsFail(right, 'double', HIDDEN)).toBeUndefined();
    const wrong = await workspace('export const double = (n: number) => n;');
    expect(hiddenTestsFail(wrong, 'double', HIDDEN)).toContain('fail');
  });

  test('red records parse; broken lines are left out', async () => {
    const dir = await workspace('');
    await mkdir(join(dir, 'docs', 'specs'), { recursive: true });
    await writeFile(
      join(dir, 'docs', 'specs', 'x.red.jsonl'),
      `${JSON.stringify({ task: 'T1', verdict: 'red', files: [{ path: 'src/double.ts', blob: 'b' }] })}\nnot json\n`,
    );
    expect(redRecords(dir, 'x').map((record) => record.task)).toEqual(['T1']);
    expect(redRecords(dir, 'missing')).toEqual([]);
  });

  test('blobOf is git hash-object, empty for a missing file', async () => {
    const dir = await workspace('x\n');
    expect(blobOf(dir, 'src/double.ts')).toBe(
      '587be6b4c3f93f93c489c0111bba5596147a26cb',
    );
    expect(blobOf(dir, 'nope.ts')).toBe('');
  });
});
