import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readdir, symlink, writeFile } from 'node:fs/promises';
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

  test('scans only the staged files in staged mode', async () => {
    const root = await repoWith(
      'config.ts',
      `export const token = '${FAKE_TOKEN}';\n`,
    );
    expect((await checkSecrets(root, 'staged')).findings).toEqual([]);
    await exec(['git', 'add', 'config.ts'], { cwd: root });
    expect((await checkSecrets(root, 'staged')).findings).toHaveLength(1);
  });
});

describe('the staged files, whatever git makes of their diff', () => {
  const LEAK = `const t = '${FAKE_TOKEN}';\n`;
  const git = async (root: string, ...args: string[]): Promise<void> => {
    const { code, stderr } = await exec(['git', ...args], { cwd: root });
    if (code !== 0) throw new Error(stderr);
  };
  const stagedIn = async (root: string): Promise<string[]> =>
    (await checkSecrets(root, 'staged')).findings.map(
      ({ file, message }) => `${file ?? ''}: ${message}`,
    );
  const FOUND = ['config.ts: possible secret (github-pat), redacted'];

  test.each([
    ['color.ui', 'always'],
    ['color.diff', 'always'],
    ['diff.noprefix', 'true'],
    ['diff.mnemonicPrefix', 'true'],
    ['diff.external', 'true'],
    ['diff.hide.textconv', 'true'],
    ['diff.hide.command', 'true'],
  ])('%s = %s', async (key, value) => {
    const root = await repoWith('config.ts', LEAK);
    await writeFile(join(root, '.git/info/attributes'), '*.ts diff=hide\n');
    await git(root, 'config', key, value);
    await git(root, 'add', 'config.ts');
    expect(await stagedIn(root)).toEqual(FOUND);
  });

  test('a binary attribute and a NUL byte', async () => {
    const marked = await repoWith('config.ts', LEAK);
    await writeFile(join(marked, '.gitattributes'), '*.ts binary\n');
    await git(marked, 'add', '.');
    expect(await stagedIn(marked)).toEqual(FOUND);
    const nul = await repoWith('config.ts', `\u0000\u0001\n${LEAK}`);
    await git(nul, 'add', '.');
    expect(await stagedIn(nul)).toEqual(FOUND);
  });

  test('as the index holds them, not the work tree', async () => {
    const root = await repoWith('config.ts', LEAK);
    await git(root, 'add', '.');
    await writeFile(join(root, 'config.ts'), 'clean\n');
    await writeFile(join(root, 'other.ts'), LEAK);
    expect(await stagedIn(root)).toEqual(FOUND);
    await git(root, 'add', 'config.ts');
    expect(await stagedIn(root)).toEqual([]);
  });

  test('in a folder, with a name of other letters, beside a deletion and a link', async () => {
    const root = await repoWith('gone.ts', LEAK);
    await git(root, 'add', '.');
    const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];
    await git(root, ...id, 'commit', '-q', '-m', 'init');
    await git(root, 'rm', '-q', 'gone.ts');
    await mkdir(join(root, 'größe "x"'));
    await writeFile(join(root, 'größe "x"/ü.ts'), LEAK);
    await symlink('nowhere', join(root, 'link'));
    await git(root, 'add', '.');
    expect(await stagedIn(root)).toEqual([
      'größe "x"/ü.ts: possible secret (github-pat), redacted',
    ]);
  });

  test("keep the repo's .gitleaksignore", async () => {
    const root = await repoWith('config.ts', LEAK);
    await git(root, 'add', '.');
    await writeFile(join(root, '.gitleaksignore'), 'config.ts:github-pat:1\n');
    expect(await stagedIn(root)).toEqual([]);
    expect((await checkSecrets(root, 'files')).findings).toEqual([]);
  });
});

describe('files that hide from the scan', () => {
  const NAMES = [
    'app.browser.ts',
    'x.target.ts',
    'notes.zip',
    'notes.gz',
    'dir.tar/plain.ts',
    'dir.tar/b.tar.gz',
  ];

  test('a name that looks like an archive hides nothing, in both modes', async () => {
    const root = await repoWith('clean.ts', 'x\n');
    await mkdir(join(root, 'dir.tar'));
    for (const name of NAMES)
      await writeFile(join(root, name), `const t = '${FAKE_TOKEN}';\n`);
    await exec(['git', 'add', '.'], { cwd: root });
    for (const mode of ['files', 'staged'] as const) {
      const { findings } = await checkSecrets(root, mode);
      expect(findings.map(({ file }) => file ?? '').toSorted()).toEqual(
        NAMES.toSorted(),
      );
    }
    await writeFile(
      join(root, '.gitleaksignore'),
      NAMES.map((name) => `${name}:github-pat:1\n`).join(''),
    );
    for (const mode of ['files', 'staged'] as const)
      expect((await checkSecrets(root, mode)).findings).toEqual([]);
  });

  test('a link with such a name does not lead the scan out of the repo', async () => {
    const outside = await repoWith('key.txt', `const t = '${FAKE_TOKEN}';\n`);
    const root = await repoWith('clean.ts', 'x\n');
    await symlink(join(outside, 'key.txt'), join(root, 'link.gz'));
    expect((await checkSecrets(root, 'files')).findings).toEqual([]);
  });

  test('two staged names that differ only in case are both scanned', async () => {
    const root = await repoWith('blob', `const t = '${FAKE_TOKEN}';\n`);
    const { stdout } = await exec(['git', 'hash-object', '-w', 'blob'], {
      cwd: root,
    });
    const names = ['Dir/a.ts', 'dir/A.ts', 'dir/a.ts', 'dir/a.ts.d/x', 'DIR'];
    for (const name of names) {
      const entry = `100644,${stdout.trim()},${name}`;
      const args = ['update-index', '--add', '--cacheinfo', entry];
      expect((await exec(['git', ...args], { cwd: root })).code).toBe(0);
    }
    const { findings } = await checkSecrets(root, 'staged');
    expect(findings.map(({ file }) => file ?? '').toSorted()).toEqual(
      names.toSorted(),
    );
  });

  test.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
    ['SIGHUP', 129],
  ] as const)('%s removes the copies', async (signal, code) => {
    const root = await repoWith('config.ts', `const t = '${FAKE_TOKEN}';\n`);
    await exec(['git', 'add', '.'], { cwd: root });
    const temp = await testTempDir('staged-temp-');
    const slow = join(await testTempDir('gitleaks-'), 'gitleaks');
    await writeFile(
      slow,
      `#!/bin/sh\n[ "$1" = version ] && echo ${GITLEAKS_VERSION} && exit 0\ntouch '${temp}/scanning'\nexec sleep 5\n`,
    );
    await chmod(slow, 0o755);
    const run = Bun.spawn(
      [
        process.execPath,
        '-e',
        "await (await import('./secrets.ts')).checkSecrets(process.env.REPO, 'staged')",
      ],
      {
        cwd: import.meta.dir,
        env: { ...process.env, REPO: root, TMPDIR: temp, GITLEAKS_BIN: slow },
        stdout: 'ignore',
        stderr: 'ignore',
      },
    );
    const copies = async (): Promise<string[]> =>
      (await readdir(temp)).filter((name) => name.includes('-staged-'));
    for (let waited = 0; waited < 10_000; waited += 20) {
      if (await Bun.file(join(temp, 'scanning')).exists()) break;
      await Bun.sleep(20);
    }
    expect(await copies()).toHaveLength(1);
    run.kill(signal);
    expect(await run.exited).toBe(code);
    expect(await copies()).toEqual([]);
  });

  test('a file that cannot be read is a finding', async () => {
    const root = await repoWith('locked.ts', 'x\n');
    await chmod(join(root, 'locked.ts'), 0);
    expect((await checkSecrets(root, 'files')).findings).toEqual([
      {
        file: 'locked.ts',
        message: 'cannot be read, so not scanned for secrets',
      },
    ]);
  });

  test('a name in decomposed letters keeps its leak', async () => {
    const name = 'prüf.ts'.normalize('NFD');
    const root = await repoWith(name, `const t = '${FAKE_TOKEN}';\n`);
    const { findings } = await checkSecrets(root, 'files');
    expect(findings.map(({ file }) => file?.normalize())).toEqual([
      'prüf.ts'.normalize(),
    ]);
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
    expect(findings[0]?.message).toContain('git diff failed');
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
