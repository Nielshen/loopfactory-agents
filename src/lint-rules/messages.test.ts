import { describe, expect, test } from 'bun:test';
import { lintFixtures } from './harness.ts';

describe('loopfactory/static-log-message', () => {
  test('reports a varying first argument of a log call', async () => {
    const source = [
      'declare const log: Record<string, (...args: unknown[]) => void>;',
      'declare const id: string;',
      'declare function getLogger(): typeof log;',
      'declare const messages: { failed: string };',
      'log.error(`upload ${id} failed`);',
      "log.error('Upload failed', { id });",
      "log.info(['Index built.', 'Ready.'].join(' '));",
      "log.warn('Disk ' + 'almost full', { id });",
      'log.debug(`plain template`);',
      'export function forward(message: string) { log.info(message); }',
      "log.error('upload ' + id);",
      'log.error(messages.failed);',
      'log.error(String(id));',
      'log.error(tag`x`);',
      'getLogger().warn(`x ${id}`);',
      'console.error(`not ${id} a structured logger`);',
      'log.format(`not ${id} a level`);',
      'declare function tag(parts: TemplateStringsArray): string;',
      'log?.error(`optional ${id}`);',
      '(log as typeof log).warn(`wrapped ${id}` as string);',
      'log.info((messages.failed)!);',
      '',
    ].join('\n');
    const run = await lintFixtures({
      rule: 'static-log-message',
      options: [{ receiver: '^(?:log|getLogger\\(\\))$' }],
      files: { 'src/log.ts': source },
    });
    expect(run.reports.map((report) => report.line)).toEqual([
      5, 11, 12, 13, 14, 15, 19, 20, 21,
    ]);
  }, 30_000);
});

describe('loopfactory/restricted-syntax', () => {
  test('reports nodes that match a configured selector, with its message', async () => {
    const run = await lintFixtures({
      rule: 'restricted-syntax',
      options: [
        [
          {
            selector: 'CatchClause[param=null]',
            message: 'Bind the caught error.',
          },
        ],
      ],
      files: {
        'src/a.ts':
          'try { JSON.parse("") } catch { }\ntry { JSON.parse("") } catch (_error) { }\n',
      },
    });
    expect(run.reports).toEqual([
      {
        file: 'src/a.ts',
        line: 1,
        column: 24,
        message: 'Bind the caught error.',
      },
    ]);
  }, 30_000);
});

describe('loopfactory/identifier-case', () => {
  test('applies the default convention', async () => {
    const source = [
      'import * as path from "node:path";',
      'import Yaml from "yaml";',
      'import { snake_name } from "./x";',
      'export const retry_count = 0;',
      'export const TIMEOUT_MS = 500;',
      'export function skip(_event: Event) { return path ?? Yaml ?? snake_name; }',
      'export function Panel() {}',
      'export interface user_shape { first_name: string }',
      'export type Point = { x: number };',
      'export const headers = { "content-type": "x", wire_key: 1 };',
      'export function bad(Some_Arg: number) { return Some_Arg; }',
      'export const { a_b, c } = { a_b: 1, c: 2 };',
      'export class Box { #inner_value = 1; readonly Size = 2; get Width() { return this.#inner_value; } }',
      'export const trailing_ = 1;',
      'export function generic<item>(value: item) { return value; }',
      'export const User = { parse: (value: unknown) => value };',
      'export type User = { name: string };',
      'export const Other = 1;',
      'export const accessors = { get Size_x() { return 1; }, set Size_x(_v: number) {} };',
      '',
    ].join('\n');
    const run = await lintFixtures({
      rule: 'identifier-case',
      files: { 'src/names.ts': source },
    });
    expect(run.reports.map((report) => [report.line, report.column])).toEqual([
      [4, 14],
      [8, 18],
      [8, 31],
      [11, 21],
      [12, 16],
      [13, 20],
      [13, 47],
      [13, 61],
      [14, 14],
      [15, 25],
      [18, 14],
    ]);
  }, 30_000);

  test('strict camelCase, modifiers and switched-off selectors', async () => {
    const source = [
      'export const readHTTPBody = 1;',
      'export class Store { private CACHE_KEY = 1; protected Other = 2; static readonly LIMIT = 3; }',
      'export const map = { "x-header": 1 };',
      '',
    ].join('\n');
    const run = await lintFixtures({
      rule: 'identifier-case',
      options: [
        [
          { selector: 'variable', format: ['strictCamelCase'] },
          { selector: 'classProperty', format: ['camelCase'] },
          {
            selector: 'classProperty',
            modifiers: ['private'],
            format: ['UPPER_CASE'],
          },
          { selector: 'property', format: ['UPPER_CASE'] },
          { selector: 'objectLiteralProperty', format: [] },
        ],
      ],
      files: { 'src/strict.ts': source },
    });
    expect(run.reports.map((report) => [report.line, report.column])).toEqual([
      [1, 14],
      [2, 55],
      [2, 82],
    ]);
  }, 30_000);

  test('rejects unknown options loudly', async () => {
    let failure: unknown;
    try {
      await lintFixtures({
        rule: 'identifier-case',
        options: [
          [{ selector: 'variable', format: ['camelCase'], prefix: 'x' }],
        ],
        files: { 'src/a.ts': 'export const a = 1;\n' },
      });
    } catch (error) {
      failure = error;
    }
    expect(String(failure)).toContain('Unexpected property "prefix"');
  }, 30_000);
});
