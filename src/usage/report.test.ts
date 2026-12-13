import { describe, expect, test } from 'bun:test';
import { report, windows } from './report.ts';
import { count } from './state.ts';
import type { Counts } from './state.ts';
import type { Kind } from './transcript.ts';

const TODAY = new Date('2026-12-02T15:00:00Z');

function counts(
  rows: readonly [string, string, Kind, string, number][],
): Counts {
  const result: Counts = new Map();
  for (const [day, repo, kind, item, times] of rows)
    for (let index = 0; index < times; index += 1)
      count(result, day, repo, kind, item);
  return result;
}

describe('windows', () => {
  test('returns consecutive spans of UTC days ending today', () => {
    expect(windows(TODAY, 30, 2)).toEqual([
      { from: '2026-11-03', to: '2026-12-02' },
      { from: '2026-10-04', to: '2026-11-02' },
    ]);
    expect(windows(TODAY, 1, 1)).toEqual([
      { from: '2026-12-02', to: '2026-12-02' },
    ]);
  });
});

describe('report', () => {
  const data = counts([
    ['2026-12-01', 'app', 'skill', 'handoff', 3],
    ['2026-11-10', 'shop', 'skill', 'handoff', 1],
    ['2026-10-20', 'app', 'skill', 'handoff', 2],
    ['2026-10-20', 'app', 'skill', 'old-skill', 4],
    ['2026-12-01', 'app', 'mcp', 'mcp__docs__query', 2],
    ['2026-12-01', 'app', 'mcp', 'mcp__docs__resolve', 1],
    ['2026-12-01', 'app', 'session', 'sessions', 2],
    ['2026-11-30', 'app', 'session', 'sessions', 1],
  ]);
  const spans = windows(TODAY, 30, 2);

  test('prints counts per item, per window and per repo', () => {
    const lines = report(data, spans);
    expect(lines).toContain('w1: 2026-11-03..2026-12-02');
    expect(lines.find((line) => line.includes('handoff'))).toMatch(
      /^ {2}handoff\s+4\s+2\s+app 3, shop 1$/,
    );
    expect(lines.find((line) => line.includes('old-skill'))).toMatch(
      /^ {2}old-skill\s+0\s+4$/,
    );
    expect(lines.find((line) => line.startsWith('  app'))).toMatch(
      /^ {2}app\s+2 d, 3 s\s+0 d, 0 s$/,
    );
  });

  test('groups MCP tools under their server', () => {
    const lines = report(data, spans);
    const server = lines.findIndex((line) => line.startsWith('  docs '));
    expect(lines[server]).toMatch(/^ {2}docs\s+3\s+0\s+app 3$/);
    expect(lines[server + 1]).toMatch(/^ {4}query\s+2/);
    expect(lines[server + 2]).toMatch(/^ {4}resolve\s+1/);
  });

  test('filters by repo and shows empty kinds', () => {
    const lines = report(data, spans, 'shop');
    expect(lines.find((line) => line.includes('handoff'))).toMatch(
      /^ {2}handoff\s+1\s+0\s+shop 1$/,
    );
    expect(lines.filter((line) => line === '  (none)')).toHaveLength(5);
  });
});
