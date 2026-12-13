import { describe, expect, test } from 'bun:test';
import { lintFixtures, reportedFiles } from './harness.ts';

describe('loopfactory/ban-enum', () => {
  test('reports plain, const and ambient enums, nothing else', async () => {
    const run = await lintFixtures({
      rule: 'ban-enum',
      files: {
        'src/plain.ts': 'export enum Tier { Free, Paid }\n',
        'src/const.ts': 'export const enum Size { Small, Large }\n',
        'src/ambient.ts': 'declare enum Mode { On, Off }\nexport {};\n',
        'src/union.ts': "export type Tier = 'free' | 'paid';\n",
        'src/tuple.ts': "export const tiers = ['free', 'paid'] as const;\n",
      },
    });
    expect(reportedFiles(run)).toEqual([
      'src/ambient.ts',
      'src/const.ts',
      'src/plain.ts',
    ]);
    expect(run.reports[0]?.line).toBe(1);
  }, 30_000);
});
