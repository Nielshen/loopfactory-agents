#!/usr/bin/env bash
# Builds the run's starting repo: main with a list module, and branch feat/pages
# with the change under review, checked out. Page numbers start at 1, but the slice treats them as 0-based.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/list.ts <<'CODE'
export function count<T>(items: readonly T[]): number {
  return items.length;
}
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/pages
mkdir -p src
cat > src/list.ts <<'CODE'
export function count<T>(items: readonly T[]): number {
  return items.length;
}

/**
 * One page of `items`. Pages are numbered from 1; `size` items per page.
 * Page 1 holds items 0 to size - 1.
 */
export function page<T>(items: readonly T[], pageNumber: number, size: number): T[] {
  if (pageNumber < 1 || size < 1) throw new RangeError('page and size start at 1');
  const start = pageNumber * size;
  return items.slice(start, start + size);
}

export function pageCount<T>(items: readonly T[], size: number): number {
  return Math.ceil(items.length / size);
}
CODE
git add -A && git commit -qm "feat: pages of a list"
