import { describe, expect, test } from 'bun:test';
import { parseCheckArgs, report } from '../check.ts';
import type { ToolResult } from '../check.ts';
import type { RuleResult } from './shared.ts';
import { isShort, shortReport } from './short-report.ts';

const green: RuleResult = { rule: 'pins', findings: [], notices: ['a note'] };
const red: RuleResult = {
  rule: 'docs',
  findings: [{ file: 'docs/a.md', line: 3, message: 'bad' }],
  notices: ['another note'],
};
const tests: ToolResult = {
  name: 'tests',
  code: 0,
  output: '(pass) a > b\n 1234 pass\n 2 skip\n 0 fail\nRan 1236 tests',
};

function short(
  rules: readonly RuleResult[],
  tools: readonly ToolResult[],
): { code: number; lines: string[] } {
  const lines: string[] = [];
  const io = {
    log: (l: string) => lines.push(l),
    error: (l: string) => lines.push(l),
  };
  return { code: shortReport(rules, tools, io, report), lines };
}

describe('the short report of check', () => {
  test('green is one line with the counts of the tests and the hidden notes', () => {
    const types = { name: 'types', code: 0, output: '', notes: ['cached'] };
    expect(short([green, green], [types, tests])).toEqual({
      code: 0,
      lines: [
        'check: green: 2 rules, types, tests 1234 pass, 2 skip (3 notes: --full shows them)',
      ],
    });
  });

  test('red prints what failed as the full report does, and one line for the rest', () => {
    const lint = {
      name: 'lint',
      code: 1,
      output: 'src/a.ts:1: no',
      notes: ['x'],
    };
    expect(short([green, red], [lint, tests])).toEqual({
      code: 1,
      lines: [
        'FAIL  docs',
        '        docs/a.md:3: bad',
        'FAIL  lint (exit 1)',
        '        src/a.ts:1: no',
        'check failed: docs, lint',
        'passed: 1 rule, tests 1234 pass, 2 skip (3 notes: --full shows them)',
      ],
    });
  });

  test('names a failing test whose output is cut away', () => {
    const block = (name: string): string[] => [
      ...Array.from({ length: 70 }, (_, i) => `line ${i} of ${name}`),
      `(fail) ${name} [1.00ms]`,
    ];
    const output = [
      'src/a.test.ts:',
      ...block('first'),
      ...block('second'),
      ' 2 fail',
    ].join('\n');
    const { lines } = short([], [{ name: 'tests', code: 1, output }]);
    expect(lines.slice(1, 3)).toEqual([
      '        cut above, failed too:',
      '        (fail) first [1.00ms]',
    ]);
    expect(lines.filter((l) => l.includes('(fail) second'))).toHaveLength(1);
  });

  test('says that a passed tool printed warnings', () => {
    const clippy = {
      name: 'clippy',
      code: 0,
      output: 'warning: x',
      showOutput: true,
    };
    expect(short([], [clippy]).lines).toEqual([
      'check: green: clippy (1 tool with warnings: --full shows them)',
    ]);
  });

  test('is the default in an agent’s session, not in CI, and a flag decides', () => {
    expect(isShort(undefined, {})).toBe(false);
    expect(isShort(undefined, { CLAUDECODE: '1' })).toBe(true);
    expect(isShort(undefined, { CLAUDECODE: '1', CI: 'true' })).toBe(false);
    expect(
      isShort(parseCheckArgs(['--full'])?.short, { CLAUDECODE: '1' }),
    ).toBe(false);
    expect(isShort(parseCheckArgs(['--short'])?.short, {})).toBe(true);
    expect(parseCheckArgs(['--staged-secrets', '--short'])).toBeUndefined();
  });
});
