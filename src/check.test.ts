import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { check, parseCheckArgs, report, safely, shardList } from './check.ts';
import { checkPrivate } from './check/private.ts';
import { exec } from './check/shared.ts';
import { testTempDir } from './machine/test-temp.ts';

function collect(): {
  lines: string[];
  io: { log: (line: string) => void; error: (line: string) => void };
} {
  const lines: string[] = [];
  return {
    lines,
    io: { log: (line) => lines.push(line), error: (line) => lines.push(line) },
  };
}

describe('parseCheckArgs', () => {
  test('reads the flags', () => {
    expect(parseCheckArgs([])).toEqual({
      fix: false,
      stagedSecrets: false,
      baseline: false,
      prune: false,
      changed: false,
    });
    expect(parseCheckArgs(['--fix', '--pr-title', 'feat: x'])).toEqual({
      fix: true,
      stagedSecrets: false,
      baseline: false,
      prune: false,
      changed: false,
      prTitle: 'feat: x',
    });
    expect(parseCheckArgs(['--staged-secrets'])).toEqual({
      fix: false,
      stagedSecrets: true,
      baseline: false,
      prune: false,
      changed: false,
    });
    expect(parseCheckArgs(['--baseline', '--prune'])).toEqual({
      fix: false,
      stagedSecrets: false,
      baseline: true,
      prune: true,
      changed: false,
    });
    expect(parseCheckArgs(['--changed', '--base', 'origin/main'])).toEqual({
      fix: false,
      stagedSecrets: false,
      baseline: false,
      prune: false,
      changed: true,
      base: 'origin/main',
    });
    expect(parseCheckArgs(['--base', 'main'])).toBeUndefined();
    expect(parseCheckArgs(['--changed', '--baseline'])).toBeUndefined();
  });

  test('rejects unknown flags, a missing title and mixed modes', () => {
    expect(parseCheckArgs(['--nope'])).toBeUndefined();
    expect(parseCheckArgs(['--pr-title'])).toBeUndefined();
    expect(parseCheckArgs(['--staged-secrets', '--fix'])).toBeUndefined();
    expect(parseCheckArgs(['--prune'])).toBeUndefined();
    expect(parseCheckArgs(['--baseline', '--fix'])).toBeUndefined();
  });
});

describe('parts', () => {
  test('reads --only, --shard, --skip-unaffected, --no-cache and --ci-plan', () => {
    expect(parseCheckArgs(['--only', 'static'])?.only).toEqual([
      'lint',
      'format',
      'types',
    ]);
    expect(parseCheckArgs(['--only', 'tests,rules'])?.only).toEqual([
      'rules',
      'tests',
    ]);
    expect(
      parseCheckArgs([
        '--only',
        'tests',
        '--shard',
        '2/3',
        '--skip-unaffected',
      ]),
    ).toMatchObject({ only: ['tests'], shard: '2/3', skipUnaffected: true });
    expect(parseCheckArgs(['--shard', '1/1'])?.shard).toBe('1/1');
    expect(parseCheckArgs(['--no-cache'])?.noCache).toBe(true);
    expect(parseCheckArgs(['--ci-plan'])?.ciPlan).toBe(true);
    expect(parseCheckArgs(['--ci', '--offline'])).toMatchObject({
      ci: true,
      offline: true,
    });
    expect(parseCheckArgs(['--only', 'artifact,static'])?.only).toEqual([
      'lint',
      'format',
      'types',
      'artifact',
    ]);
    expect(
      parseCheckArgs(['--changed', '--only', 'tests', '--shard', '1/2']),
    ).toMatchObject({ changed: true, shard: '1/2' });
  });

  test('rejects an unknown part, a bad shard and flags that do not fit', () => {
    expect(parseCheckArgs(['--only', 'docs'])).toBeUndefined();
    expect(parseCheckArgs(['--only', ''])).toBeUndefined();
    expect(parseCheckArgs(['--shard', '3/2'])).toBeUndefined();
    expect(parseCheckArgs(['--shard', '0/2'])).toBeUndefined();
    expect(parseCheckArgs(['--shard', 'x'])).toBeUndefined();
    expect(
      parseCheckArgs(['--only', 'rules', '--shard', '1/2']),
    ).toBeUndefined();
    expect(
      parseCheckArgs(['--only', 'static', '--skip-unaffected']),
    ).toBeUndefined();
    expect(parseCheckArgs(['--changed', '--skip-unaffected'])).toBeUndefined();
    expect(parseCheckArgs(['--ci-plan', '--fix'])).toBeUndefined();
    expect(parseCheckArgs(['--staged-secrets', '--no-cache'])).toBeUndefined();
    expect(parseCheckArgs(['--baseline', '--only', 'rules'])).toBeUndefined();
    expect(parseCheckArgs(['--staged-secrets', '--ci'])).toBeUndefined();
    expect(parseCheckArgs(['--ci-plan', '--offline'])).toBeUndefined();
  });

  test('one slice per CI test job', () => {
    expect(shardList(1)).toEqual(['1/1']);
    expect(shardList(3)).toEqual(['1/3', '2/3', '3/3']);
  });
});

describe('exit codes', () => {
  test('0 when every rule and tool passed', () => {
    const { io } = collect();
    const rules = [{ rule: 'branch', findings: [], notices: ['a note'] }];
    expect(report(rules, [{ name: 'lint', code: 0, output: '' }], io)).toBe(0);
  });

  test("a tool's notes follow its line: a cached pass, skipped test files", () => {
    const { io, lines } = collect();
    const tools = [
      { name: 'tests', code: 0, output: '', notes: ['2 test files skipped'] },
    ];
    expect(report([], tools, io)).toBe(0);
    expect(lines).toEqual([
      'ok    tests',
      '        note: 2 test files skipped',
    ]);
  });

  test('1 when a rule has a finding or a tool failed', () => {
    const { io, lines } = collect();
    const rules = [
      {
        rule: 'docs',
        findings: [{ file: 'docs/a.md', line: 3, message: 'bad' }],
        notices: [],
      },
    ];
    expect(report(rules, [], io)).toBe(1);
    expect(lines).toContain('        docs/a.md:3: bad');
    expect(
      report([], [{ name: 'types', code: 2, output: 'error' }], collect().io),
    ).toBe(1);
  });

  test('a failed test run shows the assertion of each failing test, however many tests passed', () => {
    const passes = (file: string): string[] =>
      Array.from({ length: 100 }, (_, i) => `(pass) ${file} > case ${i}`);
    const output = [
      'bun test v1.4.5',
      '##[group]src/a.test.ts:',
      ...passes('a'),
      '3 | expect(checked.output).not.toContain("FAIL");',
      'error: expect(received).not.toContain(expected)',
      'Received: "FAIL  pins"',
      '      at <anonymous> (src/a.test.ts:3:5)',
      '(fail) a > one command yields a green check [12.00ms]',
      '##[endgroup]',
      '##[group]src/b.test.ts:',
      ...passes('b'),
      '##[endgroup]',
      '1 tests failed:',
      '(fail) a > one command yields a green check [12.00ms]',
      ' 200 pass',
      ' 1 fail',
      'Ran 201 tests across 2 files. [1.00s]',
    ].join('\n');
    const { io, lines } = collect();
    expect(report([], [{ name: 'tests', code: 1, output }], io)).toBe(1);
    const shown = lines.join('\n');
    expect(shown).toContain('error: expect(received).not.toContain(expected)');
    expect(shown).toContain('Received: "FAIL  pins"');
    expect(shown).toContain('src/a.test.ts:');
    expect(shown).toContain(' 1 fail');
    expect(shown).not.toContain('(pass)');
    expect(shown).not.toContain('src/b.test.ts');
  });

  test('2 for a usage error', async () => {
    expect(await check(['--nope'], collect().io, {})).toBe(2);
  });
});

describe('safely', () => {
  test('turns a rule that throws, such as one run outside git, into a finding', async () => {
    const result = await safely('private', async () =>
      checkPrivate('/', { names: [] }),
    );
    expect(result.rule).toBe('private');
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.message).toContain(
      'rule failed: git ls-files failed',
    );
  });
});

describe('LOOPFACTORY_PRIVATE_NAMES scrubbing', () => {
  test('a child process that the check starts does not see the names', async () => {
    const base = await testTempDir('check-private-child-');
    const repo = join(base, 'repo');
    const observed = join(base, 'observed.json');
    await mkdir(repo);
    await exec(['git', 'init', '-q', '-b', 'feat/1-test'], { cwd: repo });
    await writeFile(
      join(repo, 'child.test.ts'),
      [
        "import { expect, test } from 'bun:test';",
        "test('child', async () => {",
        '  const names = Object.keys(process.env).filter((key) => key.startsWith("LOOPFACTORY_PRIVATE"));',
        `  await Bun.write(${JSON.stringify(observed)}, JSON.stringify({ names, marker: process.env.CHILD_MARKER }));`,
        '  expect(1).toBe(1);',
        '});',
        '',
      ].join('\n'),
    );
    // A process of its own: `Bun.spawn` without `env` passes on the
    // environment the process started with, whatever it deleted since.
    Bun.spawnSync(
      [
        process.execPath,
        join(import.meta.dir, '..', 'bin', 'loopfactory'),
        'check',
        '--only',
        'tests',
        '--no-cache',
      ],
      {
        cwd: repo,
        env: {
          ...process.env,
          CHILD_MARKER: 'passed on',
          LOOPFACTORY_PRIVATE_NAMES: 'ZirconiaSecretCorp',
          LOOPFACTORY_PRIVATE_NAMES_FILE: join(base, 'names.txt'),
        },
      },
    );
    expect(JSON.parse(await readFile(observed, 'utf8'))).toEqual({
      names: [],
      marker: 'passed on',
    });
  }, 30_000);

  test('deletes LOOPFACTORY_PRIVATE_NAMES before importing harness.config.ts while still enforcing it in private', async () => {
    const base = await testTempDir('check-private-env-');
    const repo = join(base, 'repo');
    const observedPath = join(base, 'observed.json');
    await mkdir(repo);
    await exec(['git', 'init', '-q', '-b', 'feat/1-test'], { cwd: repo });
    await writeFile(
      join(repo, 'harness.config.ts'),
      [
        "import { writeFileSync } from 'node:fs';",
        `writeFileSync(${JSON.stringify(observedPath)}, JSON.stringify({`,
        '  names: process.env.LOOPFACTORY_PRIVATE_NAMES === undefined ? "unset" : process.env.LOOPFACTORY_PRIVATE_NAMES,',
        '  file: process.env.LOOPFACTORY_PRIVATE_NAMES_FILE === undefined ? "unset" : process.env.LOOPFACTORY_PRIVATE_NAMES_FILE,',
        '}));',
        'export default {};',
        '',
      ].join('\n'),
    );
    const secretName = 'ZirconiaSecretCorp';
    await writeFile(join(repo, 'leak.md'), `Built for ${secretName}\n`);
    const savedNames = process.env.LOOPFACTORY_PRIVATE_NAMES;
    const savedFile = process.env.LOOPFACTORY_PRIVATE_NAMES_FILE;
    process.env.LOOPFACTORY_PRIVATE_NAMES = secretName;
    process.env.LOOPFACTORY_PRIVATE_NAMES_FILE = join(base, 'names.txt');
    const out = collect();
    try {
      const code = await check(['--only', 'rules'], out.io, process.env, repo);
      expect(code).toBe(1);
      expect(process.env.LOOPFACTORY_PRIVATE_NAMES).toBeUndefined();
      expect(process.env.LOOPFACTORY_PRIVATE_NAMES_FILE).toBeUndefined();
      const observed: unknown = JSON.parse(
        await readFile(observedPath, 'utf8'),
      );
      expect(observed).toEqual({ names: 'unset', file: 'unset' });
      const output = out.lines.join('\n');
      expect(output).toContain('FAIL  private');
      expect(output).toContain(
        'leak.md:1: private name #1 from the private names list',
      );
    } finally {
      if (savedNames === undefined)
        delete process.env.LOOPFACTORY_PRIVATE_NAMES;
      else process.env.LOOPFACTORY_PRIVATE_NAMES = savedNames;
      if (savedFile === undefined)
        delete process.env.LOOPFACTORY_PRIVATE_NAMES_FILE;
      else process.env.LOOPFACTORY_PRIVATE_NAMES_FILE = savedFile;
    }
  }, 30_000);
});
