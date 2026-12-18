import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { parseCase, readCase } from './case.ts';

const checks = [{ name: 'no-sleep', path: '/x/checks/no-sleep.ts' }];
const valid = {
  name: 'demo',
  tags: [
    'skill:tests-under-load',
    'verb:slot',
    'lesson:no-sleep-poll',
    'insurance',
  ],
  max_turns: 20,
  allowed_tools: ['Read', 'Bash'],
};

describe('parseCase', () => {
  test('reads a valid case and derives its targets from the tags', () => {
    const { value, problems } = parseCase(valid, 'demo', checks);
    expect(problems).toEqual([]);
    expect(value?.targets).toEqual(['skill:tests-under-load']);
    expect(value?.timeoutSeconds).toBe(600);
  });

  test('reports every problem', () => {
    const { value, problems } = parseCase(
      { ...valid, name: 'other', tags: ['bogus'], max_turns: 0, extra: 1 },
      'demo',
      [],
    );
    expect(value).toBeUndefined();
    expect(problems).toEqual([
      'unknown key extra',
      'name must be demo',
      'tag bogus is not skill:, agent:, verb:, lesson: or insurance',
      'max_turns must be a positive integer',
      'checks/ holds no .ts check',
    ]);
  });
});

test('path takes workspace-relative directories only', () => {
  expect(
    parseCase({ ...valid, path: ['stubs'] }, 'demo', checks).value?.path,
  ).toEqual(['stubs']);
  for (const bad of [
    ['/usr/bin'],
    ['../x'],
    ['a/../../b'],
    ['a:b'],
    ['.'],
    ['./'],
    'x',
  ])
    expect(parseCase({ ...valid, path: bad }, 'demo', checks).problems).toEqual(
      [
        'path must be a list of directories below the case folder, without . or ..',
      ],
    );
});

describe('readCase', () => {
  test('reads the shipped first case', async () => {
    const root = join(import.meta.dir, '..', '..');
    const evalCase = await readCase(root, 'no-foreground-sleep');
    expect(evalCase.targets).toEqual(['skill:tests-under-load']);
    expect(evalCase.checks.map((check) => check.name)).toEqual([
      'build-finished',
      'no-sleep',
    ]);
  });
});
