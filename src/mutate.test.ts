import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_REPORT_PATH,
  MINIMUM_TIMEOUT_MS,
  MutationInputError,
  TIMEOUT_FACTOR,
  mutate,
  parseOptions,
  parseTargets,
  runMutation,
  scoreTenths,
} from './mutate.ts';
import type { MutationDeps, MutationOptions, TestOutcome } from './mutate.ts';
import { capture, fixtureRepo, removeFixtures } from './quality/test-repo.ts';

afterAll(removeFixtures);

const RULES = 'src/rules.ts';
const LAW = 'src/law.ts';
// Three mutants: `<` at 1:34, `&&` at 2:33, `true` at 3:30.
const RULES_TEXT = [
  'export const small = (a, b) => a < b;',
  'export const both = (a, b) => a && b;',
  'export const allowed = () => true;',
  '',
].join('\n');
// One mutant: `+` at 1:32.
const LAW_TEXT = 'export const sum = (a, b) => a + b;\n';

function fake({
  outcome,
  changed = [],
  cleanMs = 2000,
}: FakeOptions = {}): Fake {
  const files = new Map([
    [RULES, RULES_TEXT],
    [LAW, LAW_TEXT],
  ]);
  const seen: string[] = [];
  const testCalls: { paths: string[]; timeoutMs: number }[] = [];
  const reports = new Map<string, string>();
  const progress: string[] = [];
  let clock = 0;
  const deps: MutationDeps = {
    readSource: (path) => {
      const text = files.get(path);
      if (text === undefined) return Promise.reject(new Error(`no ${path}`));
      return Promise.resolve(text);
    },
    writeSource: (path, text) => {
      files.set(path, text);
      return Promise.resolve();
    },
    isUnchanged: (path) => Promise.resolve(!changed.includes(path)),
    runTests: (paths, timeoutMs) => {
      testCalls.push({ paths: [...paths], timeoutMs });
      const under = paths.includes('test/law') ? LAW : RULES;
      const text = files.get(under) ?? '';
      seen.push(text);
      clock += cleanMs;
      return Promise.resolve(outcome?.(text) ?? 'passed');
    },
    writeReport: (path, text) => {
      reports.set(path, text);
      return Promise.resolve();
    },
    now: () => clock,
    progress: (line) => progress.push(line),
  };
  return { deps, files, seen, testCalls, reports, progress };
}

interface Fake {
  deps: MutationDeps;
  files: Map<string, string>;
  /** The text of the file under test at each `runTests` call. */
  seen: string[];
  testCalls: { paths: string[]; timeoutMs: number }[];
  reports: Map<string, string>;
  progress: string[];
}

interface FakeOptions {
  /** The outcome of a run on a text; `passed` when undefined. */
  outcome?: (text: string) => TestOutcome;
  changed?: string[];
  cleanMs?: number;
}

function targets(minimums: Record<string, number> = {}): unknown {
  return {
    targets: {
      [RULES]: { tests: ['test/rules'], minimumScore: minimums[RULES] ?? 0 },
      [LAW]: { tests: ['test/law'], minimumScore: minimums[LAW] ?? 0 },
    },
  };
}

function options(overrides: Partial<MutationOptions> = {}): MutationOptions {
  return {
    file: undefined,
    changedBase: undefined,
    changed: undefined,
    dryRun: false,
    reportPath: DEFAULT_REPORT_PATH,
    ...overrides,
  };
}

/** Kills `<=`, times out on `||`, lets every other mutant survive. */
function rulesOutcome(text: string): TestOutcome {
  if (text.includes('a <= b')) return 'failed';
  if (text.includes('a || b')) return 'timeout';
  return 'passed';
}

describe('runMutation', () => {
  test('counts killed, timeout and survived and writes the report', async () => {
    const run = fake({ outcome: rulesOutcome });
    const result = await runMutation(targets(), options(), run.deps);

    expect(result.exitCode).toBe(0);
    expect(result.report?.files).toEqual({
      [RULES]: { total: 3, killed: 1, timeout: 1, survived: 1, score: 66.6 },
      [LAW]: { total: 1, killed: 0, timeout: 0, survived: 1, score: 0 },
    });
    expect(result.report?.survivors).toEqual([
      {
        id: 'boolean@3:30',
        file: RULES,
        line: 3,
        column: 30,
        kind: 'boolean',
        original: 'true',
        replacement: 'false',
      },
      {
        id: 'arithmetic@1:32',
        file: LAW,
        line: 1,
        column: 32,
        kind: 'arithmetic',
        original: '+',
        replacement: '-',
      },
    ]);
    expect(result.stdout).toEqual([
      `${RULES}:3:30 true → false`,
      `ok   ${RULES}: 66.6% (killed 1, timeout 1, survived 1 of 3; minimum 0.0%)`,
      `${LAW}:1:32 + → -`,
      `ok   ${LAW}: 0.0% (killed 0, timeout 0, survived 1 of 1; minimum 0.0%)`,
    ]);
    expect(JSON.parse(run.reports.get(DEFAULT_REPORT_PATH) ?? '')).toEqual(
      result.report,
    );
  });

  test('runs each mutant on the mutated text and restores the original', async () => {
    const run = fake();
    await runMutation(targets(), options({ file: RULES }), run.deps);

    // The clean run, then one run per mutant, each on one change.
    expect(run.seen).toEqual([
      RULES_TEXT,
      RULES_TEXT.replace('a < b', 'a <= b'),
      RULES_TEXT.replace('a && b', 'a || b'),
      RULES_TEXT.replace('=> true', '=> false'),
    ]);
    expect(run.files.get(RULES)).toBe(RULES_TEXT);
    expect(run.files.get(LAW)).toBe(LAW_TEXT);
  });

  test('gives a mutant ten times the clean run, at least the floor', async () => {
    const slow = fake({ cleanMs: 4000 });
    await runMutation(targets(), options({ file: RULES }), slow.deps);
    expect(slow.testCalls.slice(1).map((call) => call.timeoutMs)).toEqual([
      4000 * TIMEOUT_FACTOR,
      4000 * TIMEOUT_FACTOR,
      4000 * TIMEOUT_FACTOR,
    ]);
    expect(slow.testCalls[0]?.paths).toEqual(['test/rules']);

    const quick = fake({ cleanMs: 10 });
    await runMutation(targets(), options({ file: RULES }), quick.deps);
    expect(quick.testCalls[1]?.timeoutMs).toBe(MINIMUM_TIMEOUT_MS);
  });

  test('restores the original when the test runner throws', async () => {
    const run = fake();
    let calls = 0;
    const deps: MutationDeps = {
      ...run.deps,
      runTests: () => {
        calls += 1;
        return calls === 1
          ? Promise.resolve('passed')
          : Promise.reject(new Error('runner broke'));
      },
    };
    const failure = await runMutation(
      targets(),
      options({ file: RULES }),
      deps,
    ).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toEqual(new Error('runner broke'));
    expect(run.files.get(RULES)).toBe(RULES_TEXT);
    expect(run.reports.size).toBe(0);
  });

  test('exits 1 when a file is below its minimum', async () => {
    const run = fake({ outcome: rulesOutcome });
    const result = await runMutation(
      targets({ [RULES]: 66.7 }),
      options(),
      run.deps,
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      `FAIL ${RULES}: 66.6% (killed 1, timeout 1, survived 1 of 3; minimum 66.7%)`,
    );
    expect(result.stderr).toEqual([
      'mutate: a file is below its minimum score',
    ]);
    expect(run.reports.has(DEFAULT_REPORT_PATH)).toBe(true);
  });

  test('passes a file exactly at its minimum', async () => {
    const run = fake({ outcome: rulesOutcome });
    const result = await runMutation(
      targets({ [RULES]: 66.6 }),
      options({ file: RULES }),
      run.deps,
    );
    expect(result.exitCode).toBe(0);
  });

  test('refuses a file with uncommitted changes before mutating', async () => {
    const run = fake({ changed: [LAW] });
    const result = await runMutation(targets(), options(), run.deps);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toEqual([
      `mutate: ${LAW} has uncommitted changes; commit them before mutating it`,
    ]);
    expect(run.testCalls).toEqual([]);
    expect(run.files.get(RULES)).toBe(RULES_TEXT);
    expect(run.reports.size).toBe(0);
  });

  test('stops when the tests fail on the original', async () => {
    const run = fake({ outcome: () => 'failed' });
    const result = await runMutation(targets(), options(), run.deps);
    expect(result.exitCode).toBe(2);
    expect(result.stderr[0]).toBe(
      `mutate: the tests of ${RULES} do not pass on the original (failed): test/rules`,
    );
    expect(run.testCalls).toHaveLength(1);
    expect(run.files.get(RULES)).toBe(RULES_TEXT);
  });

  test('lists the mutants on a dry run and runs nothing', async () => {
    const run = fake({ changed: [RULES] });
    const result = await runMutation(
      targets(),
      options({ dryRun: true }),
      run.deps,
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toEqual([
      `${RULES}: 3 mutants`,
      '  relational@1:34 < → <=',
      '  logical@2:33 && → ||',
      '  boolean@3:30 true → false',
      `${LAW}: 1 mutants`,
      '  arithmetic@1:32 + → -',
    ]);
    expect(run.testCalls).toEqual([]);
    expect(run.reports.size).toBe(0);
    expect(run.files.get(RULES)).toBe(RULES_TEXT);
  });

  test('refuses a file that is not a target', async () => {
    const run = fake();
    const result = await runMutation(
      targets(),
      options({ file: 'src/other.ts' }),
      run.deps,
    );
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toEqual([
      'mutate: src/other.ts is not a mutation target',
    ]);
  });

  test('exits 2 on unusable targets', async () => {
    const result = await runMutation([], options(), fake().deps);
    expect(result.exitCode).toBe(2);
    expect(result.stderr[0]).toStartWith(
      'mutate: harness.config.ts needs mutation.targets',
    );
  });

  test('with --changed runs only the targets whose file or tests changed', async () => {
    const run = fake();
    const result = await runMutation(
      targets(),
      options({ changed: ['test/law/sum.test.ts', 'README.md'] }),
      run.deps,
    );
    expect(Object.keys(result.report?.files ?? {})).toEqual([LAW]);
    const none = await runMutation(
      targets(),
      options({ changed: ['README.md'] }),
      fake().deps,
    );
    expect(none.exitCode).toBe(0);
    expect(none.report).toBeUndefined();
    expect(none.stdout).toEqual([
      'mutate: no listed file changed; nothing to mutate',
    ]);
  });
});

describe('scoreTenths', () => {
  test('rounds down and counts timeouts as killed', () => {
    expect(scoreTenths({ total: 3, killed: 1, timeout: 1, survived: 1 })).toBe(
      666,
    );
    expect(scoreTenths({ total: 8, killed: 7, timeout: 0, survived: 1 })).toBe(
      875,
    );
  });

  test('scores a file without mutants 100%', () => {
    expect(scoreTenths({ total: 0, killed: 0, timeout: 0, survived: 0 })).toBe(
      1000,
    );
  });
});

describe('parseTargets', () => {
  test('reads tests and minimums in tenths, in config order', () => {
    const parsed = parseTargets(targets({ [RULES]: 87.5 }));
    expect([...parsed]).toEqual([
      [RULES, { tests: ['test/rules'], minimumScore: 875 }],
      [LAW, { tests: ['test/law'], minimumScore: 0 }],
    ]);
  });

  test.each([
    [[], /needs mutation.targets/],
    [{ targets: {} }, /names no file/],
    [
      { targets: { [RULES]: { tests: [], minimumScore: 0 } } },
      /non-empty list/,
    ],
    [{ targets: { [RULES]: { tests: ['t'] } } }, /minimum score/],
    [
      { targets: { [RULES]: { tests: ['t'], minimumScore: 50.25 } } },
      /at most one decimal/,
    ],
    [
      { targets: { [RULES]: { tests: ['t'], minimumScore: 101 } } },
      /from 0 to 100/,
    ],
  ])('rejects %j', (value, message) => {
    expect(() => parseTargets(value)).toThrow(message);
  });
});

describe('parseOptions', () => {
  test('reads the flags and the defaults', () => {
    expect(parseOptions([])).toEqual(options());
    expect(
      parseOptions(['--', '--file', RULES, '--dry-run', '--report', 'r.json']),
    ).toEqual(options({ file: RULES, dryRun: true, reportPath: 'r.json' }));
    expect(parseOptions(['--changed'])).toEqual(
      options({ changedBase: 'origin/main' }),
    );
    expect(parseOptions(['--changed', '--base', 'feat/x'])).toEqual(
      options({ changedBase: 'feat/x' }),
    );
  });

  test('rejects unknown flags, positionals and --base without --changed', () => {
    expect(() => parseOptions(['--fast'])).toThrow(MutationInputError);
    expect(() => parseOptions(['rules.ts'])).toThrow(MutationInputError);
    expect(() => parseOptions(['--base', 'main'])).toThrow(MutationInputError);
  });
});

describe('the command on a fixture repo', () => {
  // Two mutants (`<` and `true`); the test kills `<` only. Small on purpose:
  // each mutant is one `bun test` run of a single file.
  const files = {
    'harness.config.ts': `export default { mutation: { targets: { 'src/small.ts': { tests: ['src/small.test.ts'], minimumScore: 50 } } } };\n`,
    'src/small.ts':
      'export const small = (a: number, b: number): boolean => a < b;\nexport const on = (): boolean => true;\n',
    'src/small.test.ts':
      "import { expect, test } from 'bun:test';\nimport { small } from './small.ts';\ntest('small', () => { expect(small(1, 1)).toBe(false); });\n",
    'src/other.ts': 'export const other = 1;\n',
  };

  test('scores the target, restores it and writes the report', async () => {
    const repo = await fixtureRepo('lf-mutate-', files);
    const { io, out } = capture();
    expect(await mutate([], io, repo.root, repo.env)).toBe(0);
    expect(out).toContain('src/small.ts:2:34 true → false');
    expect(out).toContain(
      'ok   src/small.ts: 50.0% (killed 1, timeout 0, survived 1 of 2; minimum 50.0%)',
    );
    expect(await readFile(join(repo.root, 'src/small.ts'), 'utf8')).toBe(
      files['src/small.ts'],
    );
    expect(await repo.git('status', '--porcelain', '--', 'src')).toBe('');
    const report = JSON.parse(
      await readFile(join(repo.root, DEFAULT_REPORT_PATH), 'utf8'),
    ) as { files: Record<string, unknown> };
    expect(Object.keys(report.files)).toEqual(['src/small.ts']);
  }, 60_000);

  test('--changed runs nothing when no listed file changed', async () => {
    const repo = await fixtureRepo('lf-mutate-changed-', files);
    await repo.git('switch', '--quiet', '-c', 'feature');
    await repo.commit('change other', {
      'src/other.ts': 'export const other = 2;\n',
    });
    const { io, out } = capture();
    expect(
      await mutate(['--changed', '--base', 'main'], io, repo.root, repo.env),
    ).toBe(0);
    expect(out).toEqual(['mutate: no listed file changed; nothing to mutate']);
    const dry = capture();
    await repo.commit('change test', {
      'src/small.test.ts': `${files['src/small.test.ts']}// more\n`,
    });
    expect(
      await mutate(
        ['--changed', '--base', 'main', '--dry-run'],
        dry.io,
        repo.root,
        repo.env,
      ),
    ).toBe(0);
    expect(dry.out[0]).toBe('src/small.ts: 2 mutants');
  });

  test('refuses a second run while a live process holds the lock, takes over a dead one', async () => {
    const repo = await fixtureRepo('lf-mutate-lock-', files);
    const lock = join(repo.root, '.git', 'loopfactory-mutate.lock');
    await writeFile(lock, String(process.pid));
    const busy = capture();
    expect(await mutate(['--dry-run'], busy.io, repo.root, repo.env)).toBe(2);
    expect(busy.err[0]).toContain('another mutate run');
    // A pid far above any live one stands for a holder that died.
    await writeFile(lock, '99999999');
    expect(await mutate(['--dry-run'], capture().io, repo.root, repo.env)).toBe(
      0,
    );
    expect(existsSync(lock)).toBe(false);
  });

  test('on SIGINT it kills the tests, restores the target and frees the lock', async () => {
    // The tests pass on the original and hang on any mutant.
    const repo = await fixtureRepo('lf-mutate-signal-', {
      ...files,
      'harness.config.ts': `export default { mutation: { command: [${JSON.stringify(process.execPath)}, 'hang.ts'], targets: { 'src/small.ts': { tests: ['src/small.test.ts'], minimumScore: 0 } } } };\n`,
      'hang.ts': [
        "import { readFileSync, writeFileSync } from 'node:fs';",
        "if (readFileSync('src/small.ts', 'utf8').includes('a < b')) process.exit(0);",
        "writeFileSync('mutant-running', '');",
        'await new Promise((done) => setTimeout(done, 60_000));',
        '',
      ].join('\n'),
    });
    const proc = Bun.spawn(
      [process.execPath, join(import.meta.dir, 'cli.ts'), 'mutate'],
      { cwd: repo.root, env: repo.env, stdout: 'ignore', stderr: 'pipe' },
    );
    const marker = join(repo.root, 'mutant-running');
    for (let waited = 0; !existsSync(marker) && waited < 20_000; waited += 50)
      await Bun.sleep(50);
    expect(existsSync(marker)).toBe(true);
    proc.kill('SIGINT');
    expect(await proc.exited).toBe(130);
    expect(await new Response(proc.stderr).text()).toContain(
      'SIGINT, the target files are restored',
    );
    expect(await readFile(join(repo.root, 'src/small.ts'), 'utf8')).toBe(
      files['src/small.ts'],
    );
    expect(existsSync(join(repo.root, '.git', 'loopfactory-mutate.lock'))).toBe(
      false,
    );
  }, 30_000);

  test('exits 2 without a config or on a usage error', async () => {
    const repo = await fixtureRepo('lf-mutate-bare-');
    expect(await mutate([], capture().io, repo.root, repo.env)).toBe(2);
    expect(await mutate(['--x'], capture().io, repo.root, repo.env)).toBe(2);
  });
});
