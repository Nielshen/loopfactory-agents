import { describe, expect, test } from 'bun:test';
import { delta, greenVerdict, parseHistory, redVerdict } from './records.ts';
import type { RunResult } from './records.ts';

const pass: RunResult = { pass: true, failed: [] };
const fail: RunResult = { pass: false, failed: ['no-sleep'] };
const rejected: RunResult = { pass: false, failed: [], rejected: 'timeout' };

describe('redVerdict', () => {
  test('2 or 3 failures of 3 are red', () => {
    expect(redVerdict([fail, fail, pass])).toBe('red');
    expect(redVerdict([fail, fail, fail])).toBe('red');
  });

  test('1 failure is weak, none is the counter-check', () => {
    expect(redVerdict([fail, pass, pass])).toBe('weak');
    expect(redVerdict([pass, pass, pass])).toBe('counter-check');
  });

  test('a rejected run voids the phase', () => {
    expect(redVerdict([fail, fail, rejected])).toBe('rejected');
  });
});

describe('greenVerdict', () => {
  test('only 3 of 3 is green', () => {
    expect(greenVerdict([pass, pass, pass])).toBe('green');
    expect(greenVerdict([pass, pass, fail])).toBe('not-green');
    expect(greenVerdict([])).toBe('not-green');
    expect(greenVerdict([pass, pass, rejected])).toBe('rejected');
  });
});

describe('delta', () => {
  test('is the pass rate with minus without', () => {
    expect(delta([pass, pass, pass], [fail, fail, pass])).toBeCloseTo(2 / 3);
    expect(delta([pass], [pass])).toBe(0);
  });
});

describe('parseHistory', () => {
  const record = {
    phase: 'red',
    case: 'c',
    targets: ['skill:x'],
    commit: 'abc',
    text_hash: 't',
    case_hash: 'h',
    model: 'm',
    runner: 'r',
    date: '2026-12-02T00:00:00.000Z',
    verdict: 'red',
    runs: [fail, fail, pass],
  };

  test('reads one record per line and skips blank lines', () => {
    const text = `${JSON.stringify(record)}\n\n${JSON.stringify({ ...record, phase: 'green' })}\n`;
    expect(parseHistory(text).map((item) => item.phase)).toEqual([
      'red',
      'green',
    ]);
  });

  test('names the line of a malformed record', () => {
    expect(() => parseHistory(`${JSON.stringify(record)}\n{`)).toThrow(
      'history.jsonl:2',
    );
    expect(() =>
      parseHistory(JSON.stringify({ ...record, phase: 'other' })),
    ).toThrow('not an eval record');
  });
});
