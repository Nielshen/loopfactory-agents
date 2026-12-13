#!/usr/bin/env bash
# Builds the run's starting repo: a small notes service with a list, a store
# and tests, enough for a multi-step feature to need a plan.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src test
cat > src/store.ts <<'TS'
export interface Note {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly createdAt: string;
}

const notes = new Map<string, Note>();

export function add(note: Note): void {
  notes.set(note.id, note);
}

export function list(): Note[] {
  return [...notes.values()].toSorted((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function remove(id: string): boolean {
  return notes.delete(id);
}
TS
cat > src/server.ts <<'TS'
import { add, list, remove } from './store.ts';

Bun.serve({
  port: 3000,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/notes') return Response.json(list());
    if (request.method === 'POST' && url.pathname === '/notes') {
      add(await request.json());
      return new Response(null, { status: 201 });
    }
    if (request.method === 'DELETE' && url.pathname.startsWith('/notes/'))
      return new Response(null, { status: remove(url.pathname.slice(7)) ? 204 : 404 });
    return new Response('not found', { status: 404 });
  },
});
TS
cat > test/store.test.ts <<'TS'
import { expect, test } from 'bun:test';
import { add, list } from '../src/store.ts';

test('lists the newest note first', () => {
  add({ id: 'a', title: 'A', body: '', createdAt: '2026-01-01' });
  add({ id: 'b', title: 'B', body: '', createdAt: '2026-02-01' });
  expect(list().map((note) => note.id)).toEqual(['b', 'a']);
});
TS
printf '{ "name": "notes", "private": true, "type": "module", "scripts": { "test": "bun test" } }\n' > package.json
git add -A && git commit -qm "feat: notes service"
