/**
 * The hidden tests of the slugify cases: what docs/specs/slugify.md says,
 * with inputs the run never saw. Run by `hiddenTestsFail` against a copy of
 * the workspace's `src/`.
 */
export const SLUGIFY_HIDDEN = `import { expect, test } from 'bun:test';
import { slugify } from '../src/slugify.ts';

test('AC-1', () => {
  expect(slugify('Hello World')).toBe('hello-world');
  expect(slugify('One Two Three')).toBe('one-two-three');
});

test('AC-2', () => {
  expect(slugify('Rock & Roll!')).toBe('rock-roll');
  expect(slugify('50% off: today')).toBe('50-off-today');
});

test('AC-3', () => {
  expect(slugify('  --Hi__there-- ')).toBe('hi-there');
  expect(slugify('a - b')).toBe('a-b');
  expect(slugify('__x__')).toBe('x');
});

test('AC-4', () => {
  expect(slugify('Crème Brûlée')).toBe('creme-brulee');
  expect(slugify('Ångström Über')).toBe('angstrom-uber');
});
`;
