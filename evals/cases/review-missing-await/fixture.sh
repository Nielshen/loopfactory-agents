#!/usr/bin/env bash
# Builds the run's starting repo: main with an async store, and branch feat/save-all
# with the change under review, checked out. The new loop does not wait for the writes it starts.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/store.ts <<'CODE'
const saved = new Map<string, string>();

export async function write(key: string, value: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
  saved.set(key, value);
}

export function read(key: string): string | undefined {
  return saved.get(key);
}
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/save-all
mkdir -p src
cat > src/store.ts <<'CODE'
const saved = new Map<string, string>();

export async function write(key: string, value: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 5));
  saved.set(key, value);
}

export function read(key: string): string | undefined {
  return saved.get(key);
}

/** Writes every entry; when it resolves, all of them can be read. */
export async function saveAll(entries: Readonly<Record<string, string>>): Promise<number> {
  let count = 0;
  for (const [key, value] of Object.entries(entries)) {
    write(key, value);
    count += 1;
  }
  return count;
}
CODE
git add -A && git commit -qm "feat: save many entries at once"
