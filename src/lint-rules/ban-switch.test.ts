import { describe, expect, test } from 'bun:test';
import { lintFixtures, reportedFiles } from './harness.ts';

describe('loopfactory/ban-switch', () => {
  test('reports a switch statement, not its replacements', async () => {
    const run = await lintFixtures({
      rule: 'ban-switch',
      files: {
        'src/switch.ts': [
          "type Unit = 'km' | 'm';",
          'export function metres(unit: Unit): number {',
          "  switch (unit) { case 'km': return 1000; case 'm': return 1 }",
          '}',
          '',
        ].join('\n'),
        'src/lookup.ts': [
          "type Unit = 'km' | 'm';",
          'export const metresPerUnit = { km: 1000, m: 1 } satisfies Record<Unit, number>;',
          '',
        ].join('\n'),
        'src/if.ts': [
          'export function metres(unit: string): number {',
          "  if (unit === 'km') return 1000;",
          '  return 1;',
          '}',
          '',
        ].join('\n'),
      },
    });
    expect(reportedFiles(run)).toEqual(['src/switch.ts']);
    expect(run.reports[0]?.line).toBe(3);
  }, 30_000);
});
