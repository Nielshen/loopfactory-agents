import { describe, expect, test } from 'bun:test';
import { applyMutant, mutantsOf } from './mutants.ts';
import type { Mutant } from './mutants.ts';

function summary(text: string): string[] {
  return mutantsOf('snippet.ts', text).map(
    (mutant) => `${mutant.id} ${mutant.original}→${mutant.replacement}`,
  );
}

describe('mutantsOf', () => {
  test('finds equality and relational operators', () => {
    expect(
      summary('const a = x === y;\nconst b = x !== y && p < q || r >= s;\n'),
    ).toEqual([
      'equality@1:13 ===→!==',
      'equality@2:13 !==→===',
      'logical@2:19 &&→||',
      'relational@2:24 <→<=',
      'logical@2:28 ||→&&',
      'relational@2:33 >=→>',
    ]);
    expect(summary('f(a <= b, c > d);')).toEqual([
      'relational@1:5 <=→<',
      'relational@1:13 >→>=',
    ]);
  });

  test('finds arithmetic, also on bigints', () => {
    expect(summary('const n = a + b - c * d / e;')).toEqual([
      'arithmetic@1:13 +→-',
      'arithmetic@1:17 -→+',
      'arithmetic@1:21 *→/',
      'arithmetic@1:25 /→*',
    ]);
    expect(summary('const big = 10n * amount + 1n;')).toEqual([
      'arithmetic@1:17 *→/',
      'arithmetic@1:26 +→-',
    ]);
  });

  test('turns ?? into ||', () => {
    expect(summary('const v = a ?? b;')).toEqual(['logical@1:13 ??→||']);
  });

  test('removes a prefix !, one mutant per !', () => {
    expect(summary('if (!ok) run(!!flag);')).toEqual([
      'negation@1:5 !→',
      'negation@1:14 !→',
      'negation@1:15 !→',
    ]);
  });

  test('flips true and false in expressions', () => {
    expect(summary('const a = true;\nf(false);')).toEqual([
      'boolean@1:11 true→false',
      'boolean@2:3 false→true',
    ]);
  });

  test('skips types, imports, exports, strings and comments', () => {
    const text = [
      "import { a } from './a';",
      "import type { B } from './b';",
      "export { c } from './c';",
      'type T = true | false;',
      'interface I { flag: true; [key: string]: unknown }',
      'declare const d: boolean;',
      'let x: Array<true> = [];',
      'function f(p: false): asserts p is false {}',
      'const s = "a + b && !c < d === true";',
      "const t = 'x ?? y';",
      '// a + b && !c',
      '/* true || false */',
      'const u = `a + b`;',
      'const k = g<true>(x as unknown as false);',
      '',
    ].join('\n');
    expect(mutantsOf('snippet.ts', text)).toEqual([]);
  });

  test('mutates expressions inside templates and type assertions', () => {
    expect(
      summary('const s = `${a + b}`;\nconst v = (x && y) as boolean;'),
    ).toEqual(['arithmetic@1:16 +→-', 'logical@2:14 &&→||']);
  });

  test('ignores compound assignments and loose equality', () => {
    expect(summary('a += 1; b -= 2; c == d; e != f;')).toEqual([]);
  });

  test('gives stable, unique ids in order of position', () => {
    const text = 'const a = !x && (y < 2 || z === 3) ? true : n + 1n;\n';
    const first = mutantsOf('snippet.ts', text);
    const second = mutantsOf('snippet.ts', text);
    expect(second).toEqual(first);
    expect(new Set(first.map((mutant) => mutant.id)).size).toBe(first.length);
    const starts = first.map((mutant) => mutant.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    for (const mutant of first) {
      expect(text.slice(mutant.start, mutant.end)).toBe(mutant.original);
    }
  });

  test('keeps the id of a mutant when an unrelated later line changes', () => {
    const before = mutantsOf('snippet.ts', 'f(a < b);\ng(1);\n');
    const after = mutantsOf('snippet.ts', 'f(a < b);\ng(1 + 2);\n');
    expect(after.map((mutant) => mutant.id)).toEqual([
      ...before.map((mutant) => mutant.id),
      'arithmetic@2:5',
    ]);
  });
});

describe('applyMutant', () => {
  test('replaces exactly the mutant range', () => {
    const text = 'const a = x <= y; // x <= y\n';
    const [mutant] = mutantsOf('snippet.ts', text);
    if (mutant === undefined) throw new Error('no mutant');
    expect(applyMutant(text, mutant)).toBe('const a = x < y; // x <= y\n');
  });

  test('removes the ! and nothing else', () => {
    const text = 'if (!ready) go();';
    const [mutant] = mutantsOf('snippet.ts', text);
    if (mutant === undefined) throw new Error('no mutant');
    expect(applyMutant(text, mutant)).toBe('if (ready) go();');
  });

  test('applies every mutant of a text without touching the rest', () => {
    const text = 'const r = a && !b ? x + y : z ?? false;\n';
    for (const mutant of mutantsOf('snippet.ts', text)) {
      const mutated = applyMutant(text, mutant);
      expect(mutated.slice(0, mutant.start)).toBe(text.slice(0, mutant.start));
      expect(mutated.slice(mutant.start + mutant.replacement.length)).toBe(
        text.slice(mutant.end),
      );
    }
  });

  test('refuses a mutant that does not match the text', () => {
    const mutant: Mutant = {
      id: 'arithmetic@1:3',
      start: 2,
      end: 3,
      line: 1,
      column: 3,
      original: '+',
      replacement: '-',
      kind: 'arithmetic',
    };
    expect(() => applyMutant('a * b', mutant)).toThrow(/does not match/);
  });
});
