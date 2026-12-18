// A test that leaves a temp dir behind; `../test-temp.test.ts` runs it.
import { test } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('leaks a temp dir', async () => {
  await mkdtemp(join(tmpdir(), 'lf-test-leak-'));
});
