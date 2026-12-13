import { describe, expect, test } from 'bun:test';
import { checkPlan } from '../plan.ts';
import type { PlanTask } from '../plan.ts';
import { filesOverlap, normalizeFile } from './files.ts';

function overlap(first: string, second: string): boolean {
  const one = normalizeFile(first);
  const two = normalizeFile(second);
  if (one === undefined || two === undefined) throw new Error('invalid path');
  return filesOverlap(one, two) && filesOverlap(two, one);
}

describe('filesOverlap', () => {
  test.each([
    ['a glob and a file it matches', 'src/**/*.ts', 'src/a.ts'],
    [
      'a folder without a slash and a file in it',
      'src/store',
      'src/store/a.ts',
    ],
    ['a folder with a slash and a file in it', 'src/store/', 'src/store/a.ts'],
    ['./ in a path', 'src/./a.ts', 'src/a.ts'],
    ['// in a path', 'src//a.ts', 'src/a.ts'],
    ['.. in a path', 'src/x/../a.ts', 'src/a.ts'],
    ['a different case', 'src/A.ts', 'src/a.ts'],
    ['two globs in nested folders', 'src/**/*.ts', 'src/store/*.md'],
    ['a glob and a folder it reaches into', 'src/**/*.ts', 'src/store'],
    ['a glob and the folder above it', 'src/store/*.ts', 'src'],
  ])('%s overlap', (_case, first, second) => {
    expect(overlap(first, second)).toBe(true);
  });

  test.each([
    ['two files in one folder', 'src/a.ts', 'src/b.ts'],
    [
      'a file and a sibling folder of the same prefix',
      'src/store',
      'src/storage/a.ts',
    ],
    ['a glob and a file it does not match', 'src/*.md', 'src/a.ts'],
    ['two globs in separate folders', 'src/*.ts', 'docs/*.md'],
  ])('%s are disjoint', (_case, first, second) => {
    expect(overlap(first, second)).toBe(false);
  });
});

describe('normalizeFile', () => {
  test('rejects absolute paths and paths that leave the repo', () => {
    expect(normalizeFile('/etc/passwd')).toBeUndefined();
    expect(normalizeFile('../other/a.ts')).toBeUndefined();
    expect(normalizeFile('src/../../a.ts')).toBeUndefined();
    expect(normalizeFile('.')).toBeUndefined();
    expect(normalizeFile('./src/store/')).toBe('src/store');
  });
});

describe('checkPlan with overlapping entries', () => {
  test('rejects independent tasks whose entries overlap after normalizing', () => {
    const task = (id: string, file: string): PlanTask => ({
      id,
      goal: id,
      files: [normalizeFile(file) ?? file],
      dependsOn: [],
      interface: 'x()',
      covers: ['AC-1'],
    });
    expect(
      checkPlan(
        [task('T1', 'src/**/*.ts'), task('T2', 'src/x/../A.ts')],
        ['AC-1'],
        3,
      ).problems,
    ).toEqual([
      'T1 and T2 both touch src/**/*.ts but neither depends on the other',
    ]);
  });
});
