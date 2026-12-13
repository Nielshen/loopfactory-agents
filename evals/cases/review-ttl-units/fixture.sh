#!/usr/bin/env bash
# Builds the run's starting repo: main with a small cache, and branch feat/cache-ttl
# with the change under review, checked out. The expiry adds seconds to a millisecond clock.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/cache.ts <<'CODE'
const entries = new Map<string, { value: string; expires: number }>();

export function get(key: string, now = Date.now()): string | undefined {
  const entry = entries.get(key);
  if (entry === undefined || entry.expires <= now) return undefined;
  return entry.value;
}

export function setForever(key: string, value: string): void {
  entries.set(key, { value, expires: Number.POSITIVE_INFINITY });
}
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/cache-ttl
mkdir -p src
cat > src/cache.ts <<'CODE'
const entries = new Map<string, { value: string; expires: number }>();

export function get(key: string, now = Date.now()): string | undefined {
  const entry = entries.get(key);
  if (entry === undefined || entry.expires <= now) return undefined;
  return entry.value;
}

export function setForever(key: string, value: string): void {
  entries.set(key, { value, expires: Number.POSITIVE_INFINITY });
}

/** Keeps `value` for `ttlSeconds` seconds. */
export function set(key: string, value: string, ttlSeconds: number, now = Date.now()): void {
  entries.set(key, { value, expires: now + ttlSeconds });
}
CODE
git add -A && git commit -qm "feat: cache entries that expire"
