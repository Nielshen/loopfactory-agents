import { describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  checkBaseline,
  compareCounts,
  growthFindings,
  ruleId,
  updateBaseline,
} from './baseline.ts';
import { loosenings } from './loosened.ts';
import { exec } from './shared.ts';

const finding = (file: string, rule: string, line: number) => ({
  file,
  rule,
  line,
  message: `${rule} at ${line}`,
});

describe('the lint baseline', () => {
  test('names rules as the config spells them', () => {
    expect(ruleId('eslint(no-unused-vars)')).toBe('no-unused-vars');
    expect(ruleId('typescript(no-explicit-any)')).toBe(
      'typescript/no-explicit-any',
    );
    expect(ruleId('loopfactory(ban-switch)')).toBe('loopfactory/ban-switch');
  });

  test('passes when the counts equal the recorded ones', () => {
    const baseline = { files: { 'src/a.ts': { 'no-console': 2 } } };
    const findings = [
      finding('src/a.ts', 'no-console', 1),
      finding('src/a.ts', 'no-console', 5),
    ];
    expect(compareCounts(findings, baseline)).toEqual([]);
  });

  test('shows all findings of a count above the recorded one', () => {
    const baseline = { files: { 'src/a.ts': { 'no-console': 1 } } };
    const findings = [
      finding('src/a.ts', 'no-console', 1),
      finding('src/a.ts', 'no-console', 5),
      finding('src/b.ts', 'eqeqeq', 2),
    ];
    expect(
      compareCounts(findings, baseline).map((problem) => problem.message),
    ).toEqual([
      'no-console: 2 found, 1 recorded',
      '  no-console: no-console at 1',
      '  no-console: no-console at 5',
      'eqeqeq: 1 found, 0 recorded',
      '  eqeqeq: eqeqeq at 2',
    ]);
  });

  test('asks for a prune when a count fell', () => {
    const baseline = { files: { 'src/a.ts': { 'no-console': 3 } } };
    const problems = compareCounts(
      [finding('src/a.ts', 'no-console', 1)],
      baseline,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message).toContain('check --baseline --prune');
  });
});

describe('loosenings', () => {
  test('lists every loosen() through extends, with files and reason', () => {
    const config = {
      extends: [
        {
          settings: {
            loopfactory: {
              loosened: [
                {
                  rule: 'unicorn/no-null',
                  files: ['src/wire/**'],
                  reason: 'JSON carries null',
                },
                { rule: 'max-lines', reason: 'generated tables' },
              ],
            },
          },
        },
      ],
    };
    expect(loosenings(config)).toEqual([
      'unicorn/no-null loosened in src/wire/**: JSON carries null',
      'max-lines loosened: generated tables',
    ]);
  });
});

/** A git repo on `main` with a baseline and a harness pin, then a feature branch. */
async function repo(
  baseline: Record<string, Record<string, number>>,
  pin: string,
  files: Record<string, string> = {},
): Promise<{ root: string; git: (...args: string[]) => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'lf-test-baseline-'));
  const git = async (...args: string[]): Promise<void> => {
    const result = await exec(['git', ...args], { cwd: root });
    if (result.code !== 0) throw new Error(result.stderr);
  };
  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({
      name: 'product',
      devDependencies: { '@nielshen/loopfactory': pin },
    }),
  );
  await writeFile(
    join(root, 'lint-baseline.json'),
    JSON.stringify({ files: baseline }),
  );
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await git('init', '-q', '-b', 'main');
  await git('add', '.');
  await git(
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-qm',
    'base',
  );
  await git('switch', '-qc', 'feat/x');
  return { root, git };
}

const LOCAL = { PATH: process.env.PATH };

describe('baseline growth against the base branch', () => {
  test('a grown count is red', async () => {
    const { root } = await repo({ 'src/a.ts': { 'no-console': 1 } }, '0.1.0');
    try {
      const grown = {
        files: { 'src/a.ts': { 'no-console': 2 }, 'src/b.ts': { eqeqeq: 1 } },
      };
      const findings = await growthFindings(root, grown, LOCAL);
      expect(findings.map((finding) => finding.message)).toEqual([
        'no-console: baseline grew from 1 to 2; the baseline grows only in the PR that moves the harness pin',
        'eqeqeq: baseline grew from 0 to 1; the baseline grows only in the PR that moves the harness pin',
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  test('a grown count is green when the harness pin moved too', async () => {
    const { root } = await repo({ 'src/a.ts': { 'no-console': 1 } }, '0.1.0');
    try {
      await writeFile(
        join(root, 'package.json'),
        JSON.stringify({
          name: 'product',
          devDependencies: { '@nielshen/loopfactory': '0.2.0' },
        }),
      );
      const grown = { files: { 'src/a.ts': { 'no-console': 2 } } };
      expect(await growthFindings(root, grown, LOCAL)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);

  test('no base commit is red, never a silent pass', async () => {
    const { root } = await repo({}, 'v1');
    try {
      const findings = await growthFindings(
        root,
        { files: {} },
        { ...LOCAL, GITHUB_EVENT_NAME: 'pull_request' },
      );
      expect(findings[0]?.message).toContain('no base commit found');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('check with a baseline file', () => {
  const twoDebuggers =
    'export function f(): void {\n  debugger;\n  debugger;\n}\n';
  const setup = {
    '.oxlintrc.json': JSON.stringify({
      plugins: [],
      categories: { correctness: 'off' },
      rules: { 'no-debugger': 'error' },
    }),
    'knip.json': JSON.stringify({
      entry: ['src/a.ts'],
      project: ['src/**/*.ts'],
    }),
    'src/a.ts': twoDebuggers,
  };

  test('records, compares, asks for a prune and only ever shrinks with --prune', async () => {
    const { root, git } = await repo({}, 'v1', setup);
    try {
      const recorded = await updateBaseline(root, false, LOCAL);
      expect(recorded.files['src/a.ts']).toEqual({ 'no-debugger': 2 });
      await git('add', '.');
      await git(
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        'commit',
        '-qm',
        'record',
      );
      await git('branch', '-f', 'main');
      expect((await checkBaseline(root, recorded, LOCAL)).findings).toEqual([]);

      await writeFile(
        join(root, 'src/a.ts'),
        twoDebuggers.replace('debugger;\n}', 'debugger;\n  debugger;\n}'),
      );
      const more = (await checkBaseline(root, recorded, LOCAL)).findings;
      expect(more.map((finding) => finding.message)).toEqual([
        'no-debugger: 3 found, 2 recorded',
        '  no-debugger: `debugger` statement is not allowed',
        '  no-debugger: `debugger` statement is not allowed',
        '  no-debugger: `debugger` statement is not allowed',
      ]);
      expect(
        (await updateBaseline(root, true, LOCAL)).files['src/a.ts'],
      ).toEqual({ 'no-debugger': 2 });

      await writeFile(
        join(root, 'src/a.ts'),
        'export function f(): void {\n  debugger;\n}\n',
      );
      const fewer = (await checkBaseline(root, recorded, LOCAL)).findings;
      expect(fewer[0]?.message).toContain('--prune');
      const pruned = await updateBaseline(root, true, LOCAL);
      expect(pruned.files['src/a.ts']).toEqual({ 'no-debugger': 1 });
      expect((await checkBaseline(root, pruned, LOCAL)).findings).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
