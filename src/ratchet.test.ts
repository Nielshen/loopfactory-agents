import { afterAll, describe, expect, test } from 'bun:test';
import { capture, fixtureRepo, removeFixtures } from './quality/test-repo.ts';
import {
  CoverageInputError,
  coverageOf,
  coverageRatchet,
  parseLcov,
  parseMinimums,
  ratchet,
} from './ratchet.ts';

afterAll(removeFixtures);

const RULES = 'src/rules/score.ts';
const STORE = 'src/store/items.ts';
const LCOV_PATH = 'coverage/lcov.info';

/** One `lcov` record: `hit` of `found` lines hit, the rest not. */
function record(path: string, found: number, hit: number): string {
  const lines = Array.from(
    { length: found },
    (_, index) => `DA:${String(index + 1)},${index < hit ? '3' : '0'}`,
  );
  return [
    'TN:',
    `SF:${path}`,
    'FNF:1',
    'FNH:1',
    ...lines,
    `LF:${String(found)}`,
    `LH:${String(hit)}`,
    'end_of_record',
  ].join('\n');
}

function lcov(...records: string[]): string {
  return `${records.join('\n')}\n`;
}

function run(lcovText: string | undefined, minimums: unknown) {
  return coverageRatchet({ lcovText, lcovPath: LCOV_PATH, minimums });
}

describe('coverage ratchet', () => {
  test('passes a file exactly at its minimum', () => {
    const result = run(lcov(record(RULES, 1000, 973)), { [RULES]: 97.3 });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toEqual([
      `ok   ${RULES}: 97.3% (973/1000 lines, minimum 97.3%)`,
    ]);
    expect(result.stderr).toEqual([]);
  });

  test('rounds the measured value down, never up to the minimum', () => {
    // 953 of 979 lines is 97.34%; against 97.4 it fails.
    const result = run(lcov(record(RULES, 979, 953)), { [RULES]: 97.4 });
    expect(result.exitCode).toBe(1);
    expect(result.stdout[0]).toBe(
      `FAIL ${RULES}: 97.3% (953/979 lines, minimum 97.4%)`,
    );
  });

  test('fails a file below its minimum or missing, and names every one', () => {
    const result = run(
      lcov(record('src/other.ts', 4, 4), record(RULES, 10, 1)),
      {
        [RULES]: 50,
        [STORE]: 90,
      },
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      `FAIL ${STORE}: not in the coverage report`,
    );
    expect(result.stderr).toEqual([
      `ratchet: below the minimum or missing from the report: ${RULES}, ${STORE}`,
    ]);
  });

  test('matches a report that names files by absolute path, not by a suffix of a name', () => {
    const absolute = lcov(record(`/home/runner/work/app/${RULES}`, 10, 10));
    expect(
      coverageRatchet({
        lcovText: absolute,
        lcovPath: LCOV_PATH,
        minimums: { [RULES]: 100 },
        root: '/home/runner/work/app',
      }).exitCode,
    ).toBe(0);
    // Another checkout, or another package with the same relative path, never counts.
    expect(run(absolute, { [RULES]: 100 }).exitCode).toBe(1);
    expect(
      run(lcov(record(`packages/a/${RULES}`, 10, 10)), { [RULES]: 1 }).exitCode,
    ).toBe(1);
    expect(
      run(lcov(record('src/rules/xscore.ts', 10, 10)), {
        'rules/score.ts': 1,
      }).exitCode,
    ).toBe(1);
  });

  test('a missing or malformed report is an error, never a pass', () => {
    const missing = run(undefined, { [RULES]: 1 });
    expect(missing.exitCode).toBe(2);
    expect(missing.stderr[0]).toContain(`no coverage report at ${LCOV_PATH}`);
    const malformed = run('<html>not lcov</html>\n', { [RULES]: 1 });
    expect(malformed.exitCode).toBe(2);
    expect(malformed.stderr[0]).toContain(
      `${LCOV_PATH} is not a usable lcov report: line 1`,
    );
  });

  test('malformed minimums are an error', () => {
    expect(run(lcov(record(RULES, 1, 1)), undefined).exitCode).toBe(2);
    expect(
      run(lcov(record(RULES, 1, 1)), { [RULES]: 97.25 }).stderr[0],
    ).toContain('at most one decimal');
  });
});

describe('parseLcov', () => {
  test('merges records of the same file, a line keeping its highest count', () => {
    const report = parseLcov(
      'SF:./a.ts\nDA:1,0\nDA:2,1\nend_of_record\nSF:a.ts\nDA:1,2\nDA:3,0\nend_of_record\n',
    );
    expect(coverageOf(report, 'a.ts')).toEqual({ found: 3, hit: 2 });
  });

  test('accepts a DA checksum and Windows line ends', () => {
    const report = parseLcov('SF:a.ts\r\nDA:1,1,abc\r\nend_of_record\r\n');
    expect(coverageOf(report, 'a.ts')).toEqual({ found: 1, hit: 1 });
  });

  test.each([
    ['empty text', ''],
    ['a record without end_of_record', 'SF:a.ts\nDA:1,1\n'],
    ['a DA outside a record', 'DA:1,1\n'],
    ['a malformed DA', 'SF:a.ts\nDA:one,1\nend_of_record\n'],
    ['nested records', 'SF:a.ts\nSF:b.ts\nend_of_record\n'],
    ['a stray end_of_record', 'end_of_record\n'],
  ])('rejects %s', (_, text) => {
    expect(() => parseLcov(text)).toThrow(CoverageInputError);
  });
});

describe('parseMinimums', () => {
  test.each([
    ['an array', []],
    ['an empty object', {}],
    ['a string', { [RULES]: '97.3' }],
    ['above 100', { [RULES]: 100.1 }],
    ['below 0', { [RULES]: -1 }],
  ])('rejects %s', (_, value) => {
    expect(() => parseMinimums(value)).toThrow(CoverageInputError);
  });

  test('normalises paths to tenths of a percent', () => {
    expect(parseMinimums({ [`./${RULES}`]: 97.3 })).toEqual(
      new Map([[RULES, 973]]),
    );
  });
});

describe('the command', () => {
  test('reads the minimums from harness.config.ts and the report from the repo', async () => {
    const repo = await fixtureRepo('lf-ratchet-', {
      'harness.config.ts': `export default { ratchets: { coverage: { '${RULES}': 90 } } };\n`,
      [LCOV_PATH]: lcov(record(RULES, 10, 9)),
      [RULES]: 'export const score = 1;\n',
      'other.info': lcov(record(RULES, 10, 8)),
    });
    const pass = capture();
    expect(await ratchet(['coverage'], pass.io, repo.root)).toBe(0);
    expect(pass.out).toEqual([
      `ok   ${RULES}: 90.0% (9/10 lines, minimum 90.0%)`,
    ]);
    const nested = capture();
    expect(
      await ratchet(
        ['coverage', `../../${LCOV_PATH}`],
        nested.io,
        `${repo.root}/src/rules`,
        repo.env,
      ),
    ).toBe(0);
    const fail = capture();
    expect(await ratchet(['coverage', 'other.info'], fail.io, repo.root)).toBe(
      1,
    );
  });

  test('exits 2 without a config, without a report, or on a usage error', async () => {
    const bare = await fixtureRepo('lf-ratchet-bare-');
    expect(await ratchet(['coverage'], capture().io, bare.root)).toBe(2);
    const repo = await fixtureRepo('lf-ratchet-none-', {
      'harness.config.ts': `export default { ratchets: { coverage: { '${RULES}': 90 } } };\n`,
    });
    const missing = capture();
    expect(await ratchet(['coverage'], missing.io, repo.root)).toBe(2);
    expect(missing.err[0]).toContain('no coverage report');
    expect(await ratchet(['lines'], capture().io, repo.root)).toBe(2);
    expect(await ratchet(['coverage', 'a', 'b'], capture().io, repo.root)).toBe(
      2,
    );
  });
});
