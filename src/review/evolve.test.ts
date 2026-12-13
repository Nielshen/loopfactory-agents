import { describe, expect, test } from 'bun:test';
import {
  isOptionCount,
  mutate,
  nextGeneration,
  propose,
  rng,
} from './evolve.ts';
import type { EvolveQuestion, MutationSpec } from './types.ts';

const base = { body: { height: 1, tone: 'warm' }, parts: [{ size: 0.5 }] };
const spec: MutationSpec = {
  numeric: {
    'body.height': { step: 0.3, min: 0.8, max: 1.2, decimals: 2 },
    'parts.0.size': { step: 0.1 },
  },
  enum: { 'body.tone': ['warm', 'cool', 'neutral'] },
};
const LAB = 'http://127.0.0.1:3160/lab';

describe('evolve', () => {
  test('a count is missing or an integer from 1 to 6', () => {
    for (const count of [undefined, 1, 4, 6])
      expect(isOptionCount(count)).toBe(true);
    for (const count of [0, 7, 2.5, Number.NaN, '4', null])
      expect(isOptionCount(count)).toBe(false);
    expect(() => propose(base, spec, LAB, 2.5, 1)).toThrow(RangeError);
  });

  test('the same seed proposes the same options', () => {
    expect(propose(base, spec, LAB, 4, 42)).toEqual(
      propose(base, spec, LAB, 4, 42),
    );
    expect(propose(base, spec, LAB, 4, 42)).not.toEqual(
      propose(base, spec, LAB, 4, 43),
    );
  });

  test('a child changes at least one field within its bounds and leaves the base alone', () => {
    const before = structuredClone(base);
    const random = rng(1);
    for (let i = 0; i < 20; i++) {
      const { recipe, changes } = mutate(base, spec, random);
      expect(changes.length).toBeGreaterThan(0);
      const height = (recipe as typeof base).body.height;
      expect(height).toBeGreaterThanOrEqual(0.8);
      expect(height).toBeLessThanOrEqual(1.2);
    }
    expect(base).toEqual(before);
  });

  test('options carry the recipe in the page URL', () => {
    const [first] = propose(base, spec, `${LAB}?view=front`, 1, 5);
    const url = new URL(first?.url ?? '');
    expect(url.searchParams.get('view')).toBe('front');
    const encoded = url.searchParams.get('recipe') ?? '';
    expect(JSON.parse(Buffer.from(encoded, 'base64url').toString())).toEqual(
      first?.recipe,
    );
  });

  test('the next generation breeds from the pick', () => {
    const question: EvolveQuestion = {
      id: 'body',
      title: 'Body',
      type: 'evolve',
      pageUrl: LAB,
      base,
      spec,
      options: propose(base, spec, LAB, 3, 9),
    };
    const pick = question.options?.[1];
    const next = nextGeneration(question, pick?.id ?? '', 10);
    expect(next?.id).toBe('body-g2');
    expect(next?.title).toBe('Body · Generation 2');
    expect(next?.base).toEqual(pick?.recipe);
    expect(next?.options).toEqual(propose(pick?.recipe, spec, LAB, 4, 10));
    expect(nextGeneration(question, 'nope', 10)).toBeUndefined();
  });
});
