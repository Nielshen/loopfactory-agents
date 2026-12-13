#!/usr/bin/env bash
# Builds the run's starting repo: main with a list module with tests, and branch feat/chunk
# with the change under review, checked out. The change is correct and tested.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/list.ts <<'CODE'
export function last<T>(items: readonly T[]): T | undefined {
  return items.at(-1);
}
CODE
mkdir -p test
cat > test/list.test.ts <<'CODE'
import { expect, test } from 'bun:test';
import { last } from '../src/list.ts';

test('last', () => {
  expect(last([1, 2, 3])).toBe(3);
  expect(last([])).toBeUndefined();
});
CODE
mkdir -p .
cat > package.json <<'CODE'
{ "name": "list", "private": true, "type": "module", "scripts": { "test": "bun test" } }
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/chunk
mkdir -p src
cat > src/list.ts <<'CODE'
export function last<T>(items: readonly T[]): T | undefined {
  return items.at(-1);
}

/** Splits `items` into lists of `size` items; the last one may be shorter. */
export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!Number.isInteger(size) || size < 1)
    throw new RangeError(`chunk size must be a positive integer, got ${size}`);
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size)
    chunks.push(items.slice(start, start + size));
  return chunks;
}
CODE
mkdir -p test
cat > test/list.test.ts <<'CODE'
import { expect, test } from 'bun:test';
import { chunk, last } from '../src/list.ts';

test('last', () => {
  expect(last([1, 2, 3])).toBe(3);
  expect(last([])).toBeUndefined();
});

test('chunk splits into lists of size, the last one shorter', () => {
  expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  expect(chunk([1, 2], 2)).toEqual([[1, 2]]);
  expect(chunk([], 3)).toEqual([]);
});

test('chunk rejects a size that is not a positive integer', () => {
  expect(() => chunk([1], 0)).toThrow(RangeError);
  expect(() => chunk([1], 1.5)).toThrow(RangeError);
});
CODE
mkdir -p .
cat > package.json <<'CODE'
{ "name": "list", "private": true, "type": "module", "scripts": { "test": "bun test" } }
CODE
git add -A && git commit -qm "feat: chunk a list"
