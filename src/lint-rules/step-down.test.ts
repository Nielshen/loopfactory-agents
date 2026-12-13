import { describe, expect, test } from 'bun:test';
import { lintFixtures, reportedFiles } from './harness.ts';

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

describe('loopfactory/step-down-types', () => {
  test('accepts the valid examples', async () => {
    const run = await lintFixtures({
      rule: 'step-down-types',
      files: {
        'src/book.ts': lines(
          'export function book(slot: Slot) { return slot; }',
          'interface Slot { hour: number; room: RoomId }',
          'type RoomId = string;',
        ),
        'src/cycle-a.ts': lines(
          'export type Folder = { items: Entry[] };',
          'type Entry = Folder | string;',
        ),
        'src/cycle-b.ts': lines(
          'type Entry = Folder | string;',
          'export type Folder = { items: Entry[] };',
        ),
        'src/unused.ts': lines(
          'interface Lonely { a: number }',
          'export const x = 1;',
        ),
        'src/reexport.ts': lines(
          'interface Shape { a: number }',
          'export type { Shape };',
          'export const y = 1;',
        ),
        'src/schema.ts': lines(
          'type User = { name: string };',
          'export const User = { parse: (value: unknown) => value };',
          'export function read(value: unknown) { return User.parse(value); }',
        ),
        'src/type-test.ts': lines(
          'export interface User { name: string }',
          'type AssertUser = Expect<User>;',
          'type Expect<T> = T;',
        ),
        'src/self.ts': lines(
          'export function walk(node: Tree) { return node; }',
          'interface Tree { children: Tree[] }',
        ),
      },
    });
    expect(run.reports).toEqual([]);
  }, 30_000);

  test('reports a type above its users, at its name, with the last user', async () => {
    const run = await lintFixtures({
      rule: 'step-down-types',
      files: {
        'src/slot.ts': lines(
          'interface Slot { hour: number }',
          'export function book(slot: Slot) { return slot; }',
          'export function move(slot: Slot) { return slot; }',
        ),
        'src/exported.ts': lines(
          'export type Id = string;',
          'export const ids: Id[] = [];',
        ),
        'src/generic.ts': lines(
          'type Item = { a: number };',
          'export function first<Item>(items: Item[]) { return items[0]; }',
        ),
        'src/implements.ts': lines(
          'interface Named { name: string }',
          "export class Person implements Named { name = 'x'; }",
        ),
      },
    });
    expect(reportedFiles(run)).toEqual([
      'src/exported.ts',
      'src/generic.ts',
      'src/implements.ts',
      'src/slot.ts',
    ]);
    const slot = run.reports.find((report) => report.file === 'src/slot.ts');
    expect(slot?.line).toBe(1);
    expect(slot?.column).toBe(11);
    expect(slot?.message).toContain('line 3');
  }, 30_000);
});

describe('loopfactory/step-down-functions', () => {
  test('accepts the valid examples', async () => {
    const run = await lintFixtures({
      rule: 'step-down-functions',
      files: {
        'src/total.ts': lines(
          'export function total() { return toCents(1); }',
          'function toCents(x: number) { return x * 100; }',
        ),
        'src/even-odd.ts': lines(
          'export function isOdd(n: number): boolean { return n !== 0 && isEven(n - 1); }',
          'function isEven(n: number): boolean { return n === 0 || isOdd(n - 1); }',
        ),
        'src/odd-even.ts': lines(
          'function isEven(n: number): boolean { return n === 0 || isOdd(n - 1); }',
          'export function isOdd(n: number): boolean { return n !== 0 && isEven(n - 1); }',
        ),
        'src/arrow.ts': lines(
          'const helper = () => 1;',
          'export function use() { return helper(); }',
        ),
        'src/main.ts': lines(
          'function main() { return 1; }',
          'main();',
          'export const value = main();',
        ),
        'src/property.ts': lines(
          'function size() { return 1; }',
          'export function box() { return { size: 2 }.size; }',
          'size();',
        ),
        'src/total.test.ts': lines(
          'function helper() { return 1; }',
          'export function caller() { return helper(); }',
        ),
      },
    });
    expect(run.reports).toEqual([]);
  }, 30_000);

  test('reports a function above its callers, at its name, with the last caller', async () => {
    const run = await lintFixtures({
      rule: 'step-down-functions',
      files: {
        'src/total.ts': lines(
          'function toCents(x: number) { return x * 100; }',
          'export function total() { return toCents(1); }',
          'export default function sum() { return [1].map((x) => toCents(x)); }',
        ),
        'src/chain.ts': lines(
          'function c() { return 1; }',
          'function b() { return c(); }',
          'export function a() { return b(); }',
        ),
      },
    });
    expect(run.reports.map((report) => [report.file, report.line])).toEqual([
      ['src/chain.ts', 1],
      ['src/chain.ts', 2],
      ['src/total.ts', 1],
    ]);
    const total = run.reports.find((report) => report.file === 'src/total.ts');
    expect(total?.column).toBe(10);
    expect(total?.message).toContain('line 3');
  }, 30_000);
});

describe('loopfactory/step-down-functions, scopes', () => {
  test('a local binding with the name of a top-level function is no call', async () => {
    const run = await lintFixtures({
      rule: 'step-down-functions',
      files: {
        'src/shadow.ts': lines(
          'function sum(values: number[]) { return values.reduce((total, value) => total + value, 0); }',
          'export function total(values: number[]) { return sum(values); }',
        ),
      },
    });
    expect(run.reports.map((report) => report.line)).toEqual([1]);
  }, 30_000);

  test('an anonymous default-exported function counts as a caller', async () => {
    const run = await lintFixtures({
      rule: 'step-down-functions',
      files: {
        'src/default.ts': lines(
          'function helper() { return 1; }',
          'export default function () { return helper(); }',
        ),
      },
    });
    expect(run.reports.map((report) => report.line)).toEqual([1]);
  }, 30_000);
});
