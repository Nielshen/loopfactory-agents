#!/usr/bin/env bash
# Builds the run's starting repo: main with an order module, and branch feat/discount
# with the change under review, checked out. The threshold excludes the amount the comment includes.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/orders.ts <<'CODE'
export interface Order {
  readonly total: number;
}

export function vat(order: Order): number {
  return Math.round(order.total * 0.2 * 100) / 100;
}
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/discount
mkdir -p src
cat > src/orders.ts <<'CODE'
export interface Order {
  readonly total: number;
}

export function vat(order: Order): number {
  return Math.round(order.total * 0.2 * 100) / 100;
}

/** Orders of 100 or more get 10 % off. */
export function discount(order: Order): number {
  if (order.total > 100) return Math.round(order.total * 0.1 * 100) / 100;
  return 0;
}
CODE
git add -A && git commit -qm "feat: discount for large orders"
