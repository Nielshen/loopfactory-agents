import { describe, expect, test } from 'bun:test';
import { base } from './knip.ts';

describe('knip base', () => {
  test('without nested workspaces the entries and the project stay at the top', () => {
    expect(base({ entry: ['*.config.ts'] })).toEqual({
      entry: ['*.config.ts'],
      project: ['**/*.{ts,tsx}'],
      ignore: [],
    });
  });

  test('a nested workspace gets the entries under its directory, relative to it', () => {
    expect(
      base({
        entry: ['*.config.ts', 'web/src/app/main.ts', 'web/*.config.ts'],
        workspaces: ['web'],
      }),
    ).toEqual({
      ignore: [],
      workspaces: {
        '.': { entry: ['*.config.ts'], project: ['**/*.{ts,tsx}'] },
        web: {
          entry: ['src/app/main.ts', '*.config.ts'],
          project: ['**/*.{ts,tsx}'],
        },
      },
    });
  });
});
