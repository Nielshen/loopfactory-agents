import { describe, expect, test } from 'bun:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GITLEAKS_VERSION,
  checkSecrets,
  gitleaksVersionFinding,
} from './secrets.ts';
import { exec } from './shared.ts';

// A fake token in the shape of a GitHub personal access token, put together
// at run time so this file passes the scan it tests.
const FAKE_TOKEN = ['ghp', 'R7xQ2mVb9KpL4sT8wZ1yN6cH3jF5dA0eG2uI'].join('_');

async function repoWith(file: string, content: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-secrets-'));
  await exec(['git', 'init', '-q'], { cwd: root });
  await writeFile(join(root, file), content);
  return root;
}

describe('checkSecrets', () => {
  test('passes a repo without secrets', async () => {
    const root = await repoWith('clean.ts', 'export const answer = 42;\n');
    expect((await checkSecrets(root, 'files')).findings).toEqual([]);
  });

  test('fails on a fake key in a file', async () => {
    const root = await repoWith(
      'config.ts',
      `export const token = '${FAKE_TOKEN}';\n`,
    );
    const result = await checkSecrets(root, 'files');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toContain('possible secret');
    expect(result.findings[0]?.file).toBe('config.ts');
    expect(JSON.stringify(result.findings)).not.toContain(FAKE_TOKEN);
  });

  test('scans only the staged changes in staged mode', async () => {
    const root = await repoWith(
      'config.ts',
      `export const token = '${FAKE_TOKEN}';\n`,
    );
    expect((await checkSecrets(root, 'staged')).findings).toEqual([]);
    await exec(['git', 'add', 'config.ts'], { cwd: root });
    expect((await checkSecrets(root, 'staged')).findings).toHaveLength(1);
  });
});

describe('gitleaksVersionFinding', () => {
  test('accepts the pinned version', () => {
    expect(gitleaksVersionFinding(`${GITLEAKS_VERSION}\n`)).toBeUndefined();
  });

  test('rejects another version', () => {
    expect(gitleaksVersionFinding('8.0.0')?.message).toContain(
      GITLEAKS_VERSION,
    );
  });
});

describe('the gitleaks pin', () => {
  test('is the same in the rule and in the CI workflow', async () => {
    const workflow = await Bun.file(
      new URL('../../.github/workflows/check.yml', import.meta.url),
    ).text();
    expect(workflow).toContain(`GITLEAKS_VERSION: ${GITLEAKS_VERSION}\n`);
    expect(workflow).toMatch(/GITLEAKS_SHA256: [0-9a-f]{64}\n/);
  });
});
