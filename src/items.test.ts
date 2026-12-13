import { describe, expect, test } from 'bun:test';
import { compareMoved, cutItems } from './items.ts';

const lines = (...text: string[]): string => `${text.join('\n')}\n`;

describe('cutItems', () => {
  test('cuts a file into kinds, with comments attached as the spec says', () => {
    const text = lines(
      '#!/usr/bin/env bun',
      "import { a } from './a.ts';",
      '',
      '// ---- section ----',
      '',
      '/** Doc of total. */',
      'export function total() { return a; } // trailing',
      'export function pick(x: string): string;',
      'export function pick(x: number): number;',
      'export function pick(x: string | number) { return x; }',
      'interface Slot { hour: number }',
      'export default function () {}',
    );
    const items = cutItems('a.ts', text);
    expect(
      items.map((item) => [item.kind, item.name ?? item.text.split('\n')[0]]),
    ).toEqual([
      ['fixed', '#!/usr/bin/env bun'],
      ['fixed', "import { a } from './a.ts';"],
      ['fixed', '// ---- section ----'],
      ['function', 'total'],
      ['fixed', 'export function pick(x: string): string;'],
      ['type', 'Slot'],
      ['function', 'export default function () {}'],
    ]);
    expect(items[3]?.text).toBe(
      '/** Doc of total. */\nexport function total() { return a; } // trailing',
    );
  });

  test('throws on a file that does not parse', () => {
    expect(() => cutItems('a.ts', 'export function (')).toThrow(
      'does not parse',
    );
  });
});

describe('compareMoved', () => {
  const before = lines(
    "import { x } from './x.ts';",
    'function helper() { return x; }',
    '',
    'export function main() { return helper(); }',
    'type Id = string;',
    'export const ids: Id[] = [];',
  );
  const after = lines(
    "import { x } from './x.ts';",
    'export function main() { return helper(); }',
    '',
    'function helper() { return x; }',
    'export const ids: Id[] = [];',
    '',
    'type Id = string;',
  );

  test('accepts a pure move and names what went down', () => {
    const result = compareMoved('a.ts', before, after);
    expect(result.problems).toEqual([]);
    expect(result.moved.map((item) => item.name)).toEqual(['helper', 'Id']);
  });

  test('rejects one token changed inside a moved function', () => {
    const result = compareMoved(
      'a.ts',
      before,
      after.replace('return x;', 'return x + 1;'),
    );
    expect(result.problems).toEqual([
      'changed or removed: function helper() { return x; }',
      'changed or added: function helper() { return x + 1; }',
    ]);
  });

  test('rejects fixed items in another order', () => {
    const swapped = lines(
      'export const ids: Id[] = [];',
      "import { x } from './x.ts';",
      'function helper() { return x; }',
      'export function main() { return helper(); }',
      'type Id = string;',
    );
    expect(compareMoved('a.ts', before, swapped).problems[0]).toStartWith(
      'fixed item 1 differs',
    );
  });

  test('a parse error is a problem, never a pass', () => {
    expect(
      compareMoved('a.ts', before, 'export function (').problems[0],
    ).toContain('does not parse');
  });
});

describe('compareMoved, edge cases', () => {
  test('a comment run before the first statement is a fixed item and may not move', () => {
    const before = lines(
      '/** @jsxImportSource preact */',
      'function helper() { return 1; }',
      '',
      'export function main() { return helper(); }',
    );
    expect(cutItems('a.tsx', before)[0]?.kind).toBe('fixed');
    const dragged = lines(
      'export function main() { return helper(); }',
      '',
      '/** @jsxImportSource preact */',
      'function helper() { return 1; }',
    );
    expect(compareMoved('a.tsx', before, dragged).problems).not.toEqual([]);
    const kept = lines(
      '/** @jsxImportSource preact */',
      'export function main() { return helper(); }',
      '',
      'function helper() { return 1; }',
    );
    expect(compareMoved('a.tsx', before, kept).problems).toEqual([]);
  });

  test("a directive that stops being one is a change: 'use client' and 'use strict'", () => {
    for (const directive of ["'use client';", "'use strict';"]) {
      const before = lines(directive, 'export function a() { return 1; }');
      const after = lines('export function a() { return 1; }', directive);
      expect(compareMoved('a.ts', before, after).problems[0]).toStartWith(
        'fixed item 1 differs',
      );
    }
  });

  test('two declarations of one name keep their order in a script file', () => {
    const before = lines(
      'function f() { return 1; }',
      'function f() { return 2; }',
      'f();',
    );
    const after = lines(
      'function f() { return 2; }',
      'function f() { return 1; }',
      'f();',
    );
    expect(compareMoved('a.cjs', before, after).problems).toEqual([
      'the declarations of `f` changed their order',
    ]);
  });

  test('a move in a file with a lint directive range is not verified', () => {
    const before = lines(
      "import { x } from './x.ts';",
      'function helper() { return x; }',
      '/* oxlint-disable no-console */',
      'export function main() { return helper(); }',
      '/* oxlint-enable no-console */',
    );
    const after = lines(
      "import { x } from './x.ts';",
      '/* oxlint-disable no-console */',
      'export function main() { return helper(); }',
      '/* oxlint-enable no-console */',
      '',
      'function helper() { return x; }',
    );
    expect(compareMoved('a.ts', before, after).problems[0]).toContain(
      'disable or enable range',
    );
  });
});
