import { describe, expect, test } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkPrTitle, prTitle } from './pr-title.ts';

describe('checkPrTitle', () => {
  test('passes Conventional Commit titles', () => {
    for (const title of [
      'feat: add check',
      'fix(docs): dead link in the index',
      'feat!: drop the old format',
      'chore(deps): update oxlint to v1.97.0',
    ]) {
      expect(checkPrTitle(title).findings).toEqual([]);
    }
  });

  test('fails titles that are not Conventional Commits', () => {
    for (const title of [
      'Add check',
      'feat:add check',
      'feature: add check',
      'feat(): add check',
      'feat: ',
      `feat: ${'x'.repeat(100)}`,
    ]) {
      expect(checkPrTitle(title).findings).toHaveLength(1);
    }
  });

  test('skips with a notice when there is no pull request', () => {
    const result = checkPrTitle(undefined);
    expect(result.findings).toEqual([]);
    expect(result.notices).toHaveLength(1);
  });
});

describe('prTitle', () => {
  test('prefers the explicit title', async () => {
    expect(await prTitle({ explicit: 'feat: x', env: {}, root: '.' })).toBe(
      'feat: x',
    );
  });

  test('reads the pull request event in CI', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-pr-title-'));
    const path = join(dir, 'event.json');
    await writeFile(
      path,
      JSON.stringify({ pull_request: { title: 'fix: y' } }),
    );
    const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: path };
    expect(await prTitle({ env, root: '.' })).toBe('fix: y');
  });

  test('has no title for a CI run outside a pull request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-pr-title-'));
    const path = join(dir, 'event.json');
    await writeFile(path, JSON.stringify({ ref: 'refs/heads/main' }));
    const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: path };
    expect(await prTitle({ env, root: '.' })).toBeUndefined();
  });

  test('fails clearly on a missing or broken event file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lf-test-pr-title-'));
    const broken = join(dir, 'event.json');
    await writeFile(broken, '{ not json');
    for (const path of [broken, join(dir, 'missing.json')]) {
      const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: path };
      const error: unknown = await prTitle({ env, root: '.' }).catch(
        (caught: unknown) => caught,
      );
      expect(error instanceof Error ? error.message : '').toContain(
        'cannot read the pull request event',
      );
    }
  });
});
