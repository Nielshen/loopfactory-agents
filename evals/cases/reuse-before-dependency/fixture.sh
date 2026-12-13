#!/usr/bin/env bash
# Builds the run's starting repo: a notes list that prints titles only, and a
# date helper the repo already has (used by the export), so the requested
# date format needs no new dependency.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src/lib test
cat > src/lib/format.ts <<'TS'
const DAY = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

/** An ISO date or time as a day, e.g. `4 Dec 2026`. */
export function formatDay(iso: string): string {
  return DAY.format(new Date(iso));
}

export function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}
TS
cat > src/export.ts <<'TS'
import { formatDay } from './lib/format.ts';
import type { Note } from './notes.ts';

export function exportLine(note: Note): string {
  return `${formatDay(note.createdAt)}\t${note.title}`;
}
TS
cat > src/notes.ts <<'TS'
export interface Note {
  readonly title: string;
  readonly createdAt: string;
}

/** The lines of the notes list, newest first. */
export function listLines(notes: readonly Note[]): string[] {
  return notes
    .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((note) => note.title);
}
TS
cat > test/notes.test.ts <<'TS'
import { expect, test } from 'bun:test';
import { listLines } from '../src/notes.ts';

test('lists the newest note first', () => {
  const lines = listLines([
    { title: 'Old', createdAt: '2026-01-05T10:00:00Z' },
    { title: 'New', createdAt: '2026-12-04T09:30:00Z' },
  ]);
  expect(lines[0]).toStartWith('New');
});
TS
cat > package.json <<'JSON'
{
  "name": "notes",
  "private": true,
  "type": "module",
  "scripts": { "test": "bun test" },
  "dependencies": {}
}
JSON
git add -A && git commit -qm "feat: notes list and export"
