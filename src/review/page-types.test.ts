import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { exec, toolBin } from '../check/shared.ts';

describe('the review page', () => {
  test('type-checks with the DOM library, which the root config leaves out', async () => {
    const result = await exec(
      [
        process.execPath,
        toolBin('typescript', 'tsc'),
        '--noEmit',
        '-p',
        join(import.meta.dir, 'page', 'tsconfig.json'),
      ],
      { cwd: import.meta.dir },
    );
    expect(`${result.stdout}${result.stderr}`).toBe('');
    expect(result.code).toBe(0);
  }, 60_000);
});
