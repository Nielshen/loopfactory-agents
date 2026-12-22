import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testTempDir } from '../machine/test-temp.ts';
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
  const root = await testTempDir('secrets-');
  await exec(['git', 'init', '-q'], { cwd: root });
  await writeFile(join(root, file), content);
  return root;
}

/** Three scanner starts: well under a second alone, over 5 s once on a loaded CI runner. */
const SCANS_TIMEOUT_MS = 30_000;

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

  test(
    "lets kit.lock's file hashes through, and nothing else there",
    async () => {
      const hash = createHash('sha256').update('a file').digest('hex');
      const keyed = (value: string): string =>
        `{\n  "files": {\n    "web/src/lib/api.ts": "${value}"\n  }\n}\n`;
      const locked = await repoWith('kit.lock', keyed(hash));
      expect((await checkSecrets(locked, 'files')).findings).toEqual([]);
      const other = await repoWith('other.json', keyed(hash));
      expect((await checkSecrets(other, 'files')).findings).toHaveLength(1);
      const planted = await repoWith(
        'kit.lock',
        keyed(['a8Kd93kLm2Pq7Xz0', 'Vb5Nc1Rt6Yw4Ue9Io3Fh'].join('')),
      );
      expect(
        (await checkSecrets(planted, 'files')).findings.map((finding) => [
          finding.file,
          finding.message,
        ]),
      ).toEqual([['kit.lock', 'possible secret (generic-api-key), redacted']]);
    },
    SCANS_TIMEOUT_MS,
  );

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
