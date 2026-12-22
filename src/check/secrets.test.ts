import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, symlink, writeFile } from 'node:fs/promises';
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

describe('a scan that fails is a finding, never a pass', () => {
  const MODES = ['files', 'staged'] as const;

  /** A repo with the fake key in a staged file. */
  async function leaking(): Promise<string> {
    const root = await repoWith('config.ts', `const t = '${FAKE_TOKEN}';\n`);
    await exec(['git', 'add', 'config.ts'], { cwd: root });
    return root;
  }

  /** A stand-in for gitleaks that prints `report` and exits with `code`. */
  async function stubbed(
    report: string,
    code: number,
  ): Promise<NodeJS.ProcessEnv> {
    const bin = join(await testTempDir('gitleaks-'), 'gitleaks');
    await writeFile(
      bin,
      `#!/bin/sh\n[ "$1" = version ] && echo ${GITLEAKS_VERSION} && exit 0\nprintf '%s' '${report}'\nexit ${code}\n`,
    );
    await chmod(bin, 0o755);
    return { ...process.env, GITLEAKS_BIN: bin };
  }

  test.each(MODES)(
    'a missing or broken config (%s)',
    async (mode) => {
      const root = await leaking();
      const dir = await testTempDir('gitleaks-config-');
      const broken = join(dir, 'broken.toml');
      await writeFile(broken, '[[rules\n');
      for (const config of [join(dir, 'missing.toml'), broken]) {
        const { findings } = await checkSecrets(
          root,
          mode,
          process.env,
          config,
        );
        expect(findings).toHaveLength(1);
        expect(findings[0]?.message).toContain(
          'unable to load gitleaks config',
        );
      }
    },
    SCANS_TIMEOUT_MS,
  );

  test.each(MODES)('a report that is missing or no list (%s)', async (mode) => {
    const root = await leaking();
    const cases: [string, number, string][] = [
      ['', 0, 'no report that can be read'],
      ['[{', 0, 'no report that can be read'],
      ['{}', 0, 'no report that can be read'],
      ['[1]', 87, 'no report that can be read'],
      ['', 87, 'no report that can be read'],
      ['[]', 87, 'its report names none'],
      ['[]', 1, 'exit 1'],
      ['[]', 126, 'exit 126'],
    ];
    for (const [report, code, reason] of cases) {
      const { findings } = await checkSecrets(
        root,
        mode,
        await stubbed(report, code),
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]?.message).toContain(reason);
    }
  });

  test('a leak whose report names no file', async () => {
    const env = await stubbed('[{"RuleID":"x"}]', 87);
    const { findings } = await checkSecrets(await leaking(), 'files', env);
    expect(findings).toEqual([{ message: 'possible secret (x), redacted' }]);
  });

  test('a staged diff that git cannot read', async () => {
    const { findings } = await checkSecrets(
      await testTempDir('no-repo-'),
      'staged',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toContain('git diff --staged');
  });

  test(
    'the packed package finds the key, in both modes',
    async () => {
      const harness = join(import.meta.dir, '..', '..');
      const dir = await testTempDir('packed-');
      const packed = await exec(
        [process.execPath, 'pm', 'pack', '--quiet', '--destination', dir],
        { cwd: harness },
      );
      expect(packed.code).toBe(0);
      const [tarball = ''] = [...new Bun.Glob('*.tgz').scanSync(dir)];
      expect((await exec(['tar', '-xzf', tarball], { cwd: dir })).code).toBe(0);
      const from = join(dir, 'package');
      await symlink(join(harness, 'node_modules'), join(from, 'node_modules'));
      const script = `import { checkSecrets } from ${JSON.stringify(join(from, 'src/check/secrets.ts'))};
        const found = [];
        for (const mode of ['files', 'staged'])
          found.push((await checkSecrets(process.cwd(), mode)).findings);
        console.log(JSON.stringify(found));`;
      const run = await exec([process.execPath, '-e', script], {
        cwd: await leaking(),
      });
      const leak = {
        file: 'config.ts',
        line: 1,
        message: 'possible secret (github-pat), redacted',
      };
      expect(JSON.parse(run.stdout)).toEqual([[leak], [leak]]);
    },
    SCANS_TIMEOUT_MS,
  );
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
