import { describe, expect, test } from 'bun:test';
import { check, parseCheckArgs, report, safely } from './check.ts';
import { checkPrivate } from './check/private.ts';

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

describe('exit codes', () => {
  test('0 when every rule and tool passed', () => {
    const { io } = collect();
    const rules = [{ rule: 'branch', findings: [], notices: ['a note'] }];
    expect(report(rules, [{ name: 'lint', code: 0, output: '' }], io)).toBe(0);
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
