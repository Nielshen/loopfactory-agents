import { describe, expect, test } from 'bun:test';
import { lintFixtures } from './harness.ts';

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

describe('loopfactory/blank-line-after-function', () => {
  const valid = {
    'src/overloads.ts': lines(
      'export function pick(value: string): string;',
      'export function pick(value: number): number;',
      'export function pick(value: string | number) { return value; }',
      '',
      'export const after = 1;',
    ),
    'src/last.ts': lines(
      'export const before = 1;',
      'export function last() {}',
    ),
    'src/nested.ts': lines(
      'export function outer() {',
      '  function inner() {}',
      '',
      '  return inner;',
      '}',
    ),
    'src/trailing.ts': lines(
      'function open() {} // opens it',
      '',
      'export const x = open;',
    ),
  };
  const invalid = {
    'src/adjacent.ts': lines(
      'function open() {}',
      'export function close() { return open; }',
    ),
    'src/comment.ts': lines(
      'function open() {}',
      '// closes it',
      'export const close = open;',
    ),
    'src/block.ts': lines(
      'export function outer() {',
      '  function inner() {}',
      '  return inner;',
      '}',
    ),
    'src/default.ts': lines(
      'export default function main() {}',
      'export const x = 1;',
    ),
  };

  test('accepts the valid examples and reports the invalid ones', async () => {
    const run = await lintFixtures({
      rule: 'blank-line-after-function',
      files: { ...valid, ...invalid },
    });
    expect(run.reports.map((report) => [report.file, report.line])).toEqual([
      ['src/adjacent.ts', 1],
      ['src/block.ts', 2],
      ['src/comment.ts', 1],
      ['src/default.ts', 1],
    ]);
  }, 30_000);

  test('fixes by inserting the empty line', async () => {
    const run = await lintFixtures({
      rule: 'blank-line-after-function',
      files: invalid,
      fix: true,
    });
    expect(run.output['src/adjacent.ts']).toBe(
      lines(
        'function open() {}',
        '',
        'export function close() { return open; }',
      ),
    );
    expect(run.output['src/comment.ts']).toBe(
      lines(
        'function open() {}',
        '',
        '// closes it',
        'export const close = open;',
      ),
    );
    expect(run.output['src/block.ts']).toBe(
      lines(
        'export function outer() {',
        '  function inner() {}',
        '',
        '  return inner;',
        '}',
      ),
    );
  }, 30_000);
});

describe('loopfactory/type-tests-last', () => {
  test('accepts type tests at the end', async () => {
    const run = await lintFixtures({
      rule: 'type-tests-last',
      files: {
        'src/one.ts': lines(
          'export interface User { name: string }',
          'type Expect<T> = T;',
          'type AssertUser = Expect<User>;',
        ),
        'src/three.ts': lines(
          'export const x = 1;',
          'type Assert = 1;',
          'type Assert2 = 2;',
          'type AssertX = typeof x;',
        ),
        'src/not-a-test.ts': lines(
          'type Assertion = string;',
          'export const y: Assertion = "a";',
        ),
      },
    });
    expect(run.reports).toEqual([]);
  }, 30_000);

  test('reports misplaced tests and moves them all with one fix', async () => {
    const source = lines(
      '// User shape',
      'export interface User { name: string }',
      '// the schema agrees',
      'type AssertUser = Expect<Equal<User, ParsedUser>>;',
      'export const userSchema = { name: "string" };',
      '',
      '// unrelated note',
      '',
      'type AssertSchema = Expect<typeof userSchema>;',
      'export type ParsedUser = User;',
      'type Assert = Expect<1>;',
    );
    const run = await lintFixtures({
      rule: 'type-tests-last',
      files: { 'src/user.ts': source },
      fix: true,
    });
    expect(run.reports.map((report) => report.line)).toEqual([4, 9]);
    expect(run.output['src/user.ts']).toBe(
      lines(
        '// User shape',
        'export interface User { name: string }',
        'export const userSchema = { name: "string" };',
        '',
        '// unrelated note',
        '',
        'export type ParsedUser = User;',
        '// the schema agrees',
        'type AssertUser = Expect<Equal<User, ParsedUser>>;',
        'type AssertSchema = Expect<typeof userSchema>;',
        'type Assert = Expect<1>;',
      ),
    );
  }, 30_000);

  test('appends when no type test closes the file', async () => {
    const run = await lintFixtures({
      rule: 'type-tests-last',
      files: {
        'src/a.ts': lines('type AssertA = 1;', 'export const a = 1;'),
      },
      fix: true,
    });
    expect(run.output['src/a.ts']).toBe(
      lines('export const a = 1;', '', 'type AssertA = 1;'),
    );
  }, 30_000);
});
