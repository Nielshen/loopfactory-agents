import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { checkKnip } from './knip.ts';

const FIXTURES = fileURLToPath(new URL('fixtures/knip/', import.meta.url));

describe('checkKnip', () => {
  test('passes a project without unused code', async () => {
    expect((await checkKnip(`${FIXTURES}clean`)).findings).toEqual([]);
  }, 30_000);

  test('fails on an unused export', async () => {
    const result = await checkKnip(`${FIXTURES}unused-export`);
    expect(result.findings).toEqual([
      { file: 'math.ts', line: 5, message: 'unused export: triple' },
    ]);
  }, 30_000);

  test('fails on an export under two names, one finding per group', async () => {
    const result = await checkKnip(`${FIXTURES}duplicate-export`);
    expect(result.findings).toEqual([
      { file: 'math.ts', line: 1, message: 'duplicate export: double, twice' },
      { file: 'math.ts', line: 5, message: 'unused export: twice' },
    ]);
  }, 30_000);

  test('reports a package a workspace imports without declaring it (spec 3.11)', async () => {
    const result = await checkKnip(`${FIXTURES}unlisted`);
    expect(result.findings).toEqual([
      {
        file: 'packages/app/main.ts',
        line: 1,
        message: 'unlisted dependency: yaml',
      },
    ]);
  }, 30_000);

  test('turns a failing run without a report into a finding', async () => {
    const result = await checkKnip(`${FIXTURES}does-not-exist`);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toContain('knip failed');
  }, 30_000);
});
