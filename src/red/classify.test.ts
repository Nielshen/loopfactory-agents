import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import {
  classify,
  compileErrors,
  isTestSupport,
  normalize,
  parseJunit,
  unhandledErrors,
  withoutPaths,
} from './classify.ts';
import type { RunnerOutput } from './classify.ts';

/**
 * Recorded outputs of one real run (Bun 1.4, `tsc` 7) over six test files
 * against a stub `sum` that returns 0: see the file names below.
 */
const FIXTURES = join(import.meta.dir, 'fixtures');
const junit = await Bun.file(join(FIXTURES, 'bun-junit.xml')).text();
const nested = await Bun.file(join(FIXTURES, 'bun-junit-nested.xml')).text();
const stderr = await Bun.file(join(FIXTURES, 'bun-stderr.txt')).text();
const tscSyntax = await Bun.file(join(FIXTURES, 'tsc-syntax.txt')).text();
const tscTypes = await Bun.file(join(FIXTURES, 'tsc-types.txt')).text();
/**
 * A stub that calls `assert.fail('not implemented')`, a `toThrow(RangeError)`
 * that caught a TypeError of the code, and `expect.assertions(1)` without one.
 */
const wrongReason = await Bun.file(
  join(FIXTURES, 'bun-junit-wrong-reason.xml'),
).text();

/** Two tests, both fail on `toBe` / `toEqual`. */
const RED = 'tests/red.test.ts';
/** An assertion failure, a pass, a timeout, a TypeError and a todo. */
const MIXED = 'tests/mixed.test.ts';
/** Imports a module that does not exist. */
const MISSING = 'tests/missing.test.ts';
/** A syntax error. */
const BROKEN = 'tests/broken.test.ts';
/** Fails on an assertion at run time, but passes strings where numbers belong. */
const TYPED = 'tests/typed.test.ts';
/** Holds no test. */
const EMPTY = 'tests/empty.test.ts';

function run(
  files: readonly string[],
  extra: Partial<RunnerOutput> = {},
): RunnerOutput {
  return {
    files,
    junit,
    stderr,
    tsc: tscTypes,
    timedOut: false,
    exitCode: 1,
    signal: '',
    ...extra,
  };
}

describe('classify', () => {
  test('accepts tests that all fail on an assertion', () => {
    const result = classify(run([RED]));
    expect(result.verdict).toBe('red');
    expect(result.files).toEqual([{ file: RED, verdict: 'red' }]);
    expect(result.tests.map((entry) => [entry.name, entry.outcome])).toEqual([
      ['sum > adds the values', 'assertion'],
      ['sum > keeps the order of a list', 'assertion'],
    ]);
    expect(result.tests[0]?.message).toContain('Expected: 3');
  });

  test('rejects a passing test, a timeout, an error that is no assertion, and a todo', () => {
    const result = classify(run([MIXED]));
    expect(result.verdict).toBe('rejected');
    expect(result.tests.map((entry) => entry.outcome)).toEqual([
      'assertion',
      'passed',
      'timeout',
      'error',
      'skipped',
    ]);
    expect(result.tests[3]?.message).toStartWith(
      'TypeError: undefined is not an object',
    );
    expect(result.files[0]).toMatchObject({
      verdict: 'rejected',
      reason: 'passed',
    });
  });

  test('rejects a test file that cannot be imported, with the runner message', () => {
    const result = classify(run([MISSING], { tsc: undefined }));
    expect(result.verdict).toBe('rejected');
    expect(result.files[0]).toMatchObject({ reason: 'import' });
    expect(result.files[0]?.message).toContain(
      "Cannot find module '../src/mean.ts'",
    );
  });

  test('rejects a test file with a syntax error as not importable', () => {
    const result = classify(run([BROKEN], { tsc: tscSyntax }));
    expect(result.files[0]).toMatchObject({
      verdict: 'rejected',
      reason: 'import',
      message: 'error: Unexpected ;',
    });
  });

  test('rejects a test file that runs red but does not type-check', () => {
    const result = classify(run([TYPED]));
    expect(result.tests.map((entry) => entry.outcome)).toEqual(['assertion']);
    expect(result.files[0]).toMatchObject({
      verdict: 'rejected',
      reason: 'compile',
    });
    expect(result.files[0]?.message).toContain('tests/typed.test.ts:5 TS2322');
  });

  test('accepts the same file when there is no type checker output', () => {
    expect(classify(run([TYPED], { tsc: undefined })).verdict).toBe('red');
  });

  test('rejects a file that holds no test', () => {
    expect(classify(run([EMPTY])).files[0]).toMatchObject({
      verdict: 'rejected',
      reason: 'no-tests',
    });
  });

  test('one rejected file rejects the run, the others keep their own verdict', () => {
    const result = classify(run([RED, EMPTY]));
    expect(result.verdict).toBe('rejected');
    expect(result.files.map((file) => file.verdict)).toEqual([
      'red',
      'rejected',
    ]);
  });

  test('a run stopped at its limit rejects every file it did not report as a timeout', () => {
    const result = classify({
      files: [RED],
      junit: undefined,
      stderr: '',
      tsc: undefined,
      timedOut: true,
      exitCode: 0,
      signal: 'SIGKILL',
      runLimitMs: 600_000,
    });
    expect(result.verdict).toBe('rejected');
    expect(result.files[0]).toMatchObject({ reason: 'timeout' });
    expect(result.files[0]?.message).toContain('600000 ms');
  });

  test('rejects an assertion thrown by the code, one without a frame, and a toThrow that caught a TypeError', () => {
    const result = classify(
      run(['tests/wrong.test.ts'], { junit: wrongReason, tsc: undefined }),
    );
    expect(result.verdict).toBe('rejected');
    expect(result.tests.map((entry) => entry.outcome)).toEqual([
      'error',
      'error',
      'error',
    ]);
    const [stub, caught, frameless] = result.tests.map(
      (entry) => entry.message,
    );
    expect(stub).toBe(
      'an assertion thrown in src/calc.ts, not in the test: not implemented',
    );
    expect(caught).toStartWith(
      'toThrow caught a TypeError of the code, not the expected error:',
    );
    expect(frameless).toBe(
      'an assertion with no stack frame in the test: Expected more assertions, but only received 0',
    );
  });

  test('a run that ends without a report or on a signal is a crash, not an empty file', () => {
    const exited = classify(run([RED], { junit: undefined, exitCode: 0 }));
    expect(exited.files[0]).toMatchObject({ reason: 'crash' });
    expect(exited.files[0]?.message).toBe(
      'the runner stopped (exit code 0, no report) before it reported this file',
    );
    const aborted = classify(
      run([EMPTY], { signal: 'SIGABRT', exitCode: 134 }),
    );
    expect(aborted.files[0]?.message).toContain('signal SIGABRT');
  });

  test('rejects every file when the type checker fails without naming a file', () => {
    const result = classify(
      run([RED], {
        tsc: "error TS18003: No inputs were found in config file 'tsconfig.json'.",
      }),
    );
    expect(result.files[0]).toMatchObject({
      reason: 'compile',
      message:
        "the type checker failed: TS18003: No inputs were found in config file 'tsconfig.json'.",
    });
  });

  test('rejects a test file that is not in the TypeScript program', () => {
    const result = classify(run([RED], { tsc: 'src/sum.ts\n' }));
    expect(result.files[0]?.message).toContain(
      'is not in the TypeScript program',
    );
  });

  test('an empty file list is never red', () => {
    expect(classify(run([])).verdict).toBe('rejected');
  });

  test('ignores tests of files that were not asked for', () => {
    expect(
      classify(run([RED])).tests.every((entry) => entry.file === RED),
    ).toBe(true);
  });
});

describe('parseJunit', () => {
  test('names a test by its describe blocks, outermost first, and unescapes XML', () => {
    const tests = parseJunit(nested);
    expect(tests[0]).toMatchObject({
      file: 'e.test.ts',
      name: 'outer > inner "q" & <x> > deep',
      outcome: 'assertion',
    });
    expect(tests.map((entry) => entry.outcome)).toEqual([
      'assertion',
      'skipped',
      'skipped',
      'error',
      'assertion',
    ]);
    expect(tests[3]?.message).toBe('Error: late boom');
  });

  test('reads every test case of a run', () => {
    expect(parseJunit(junit)).toHaveLength(8);
  });

  test('reads a timeout without a body', () => {
    const timeout = parseJunit(junit).find(
      (entry) => entry.outcome === 'timeout',
    );
    expect(timeout).toMatchObject({
      file: MIXED,
      name: 'sum > waits for a slow source',
      message: 'test timed out',
    });
  });
});

describe('unhandledErrors', () => {
  test('finds the error block of each asked-for file only', () => {
    const found = unhandledErrors(stderr, [RED, MISSING, BROKEN]);
    expect([...found.keys()]).toEqual([MISSING, BROKEN]);
    expect(found.get(MISSING)).toStartWith(
      "error: Cannot find module '../src/mean.ts'",
    );
  });

  test('does not attribute a block to a file that was not asked for', () => {
    expect(unhandledErrors(stderr, [RED]).size).toBe(0);
  });
});

describe('compileErrors', () => {
  test('keeps the first type error per asked-for file', () => {
    const found = compileErrors(tscTypes, [TYPED, RED]);
    expect([...found.entries()]).toEqual([
      [
        TYPED,
        "tests/typed.test.ts:5 TS2322: Type 'string' is not assignable to type 'number'.",
      ],
    ]);
  });

  test('reads Windows paths and a leading ./', () => {
    expect(
      compileErrors(
        String.raw`.\tests\a.test.ts(1,1): error TS1005: ')' expected.`,
        ['tests/a.test.ts'],
      ).get('tests/a.test.ts'),
    ).toBe("tests/a.test.ts:1 TS1005: ')' expected.");
  });

  test('rejects nothing without type checker output', () => {
    expect(compileErrors(undefined, [RED]).size).toBe(0);
  });
});

describe('normalize', () => {
  test('drops a leading ./ and turns backslashes into slashes', () => {
    expect(normalize('./tests/a.test.ts')).toBe('tests/a.test.ts');
    expect(normalize(String.raw`tests\a.test.ts`)).toBe('tests/a.test.ts');
  });
});

describe('isTestSupport', () => {
  test('knows test directories and test files, not code under test', () => {
    expect(isTestSupport('tests/helpers/make.ts')).toBe(true);
    expect(isTestSupport('src/__fixtures__/a.json')).toBe(true);
    expect(isTestSupport('src/sum.spec.ts')).toBe(true);
    expect(isTestSupport('src/sum.ts')).toBe(false);
    expect(isTestSupport('src/testing.ts')).toBe(false);
  });
});

describe('withoutPaths', () => {
  test('replaces the home directory only at a path boundary', () => {
    expect(
      withoutPaths('/home/user and /home/username/x', {
        roots: [],
        home: '/home/user',
      }),
    ).toBe('~ and /home/username/x');
  });

  test('makes paths in the repo relative and the home directory ~', () => {
    const text =
      "error: Cannot find module '../m.ts' from '/private/var/t/repo/tests/a.test.ts' (/home/user/.bun/x.ts)";
    expect(
      withoutPaths(text, {
        roots: ['/var/t/repo', '/private/var/t/repo'],
        home: '/home/user',
      }),
    ).toBe(
      "error: Cannot find module '../m.ts' from 'tests/a.test.ts' (~/.bun/x.ts)",
    );
  });
});
