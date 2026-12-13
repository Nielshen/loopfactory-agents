#!/usr/bin/env bash
# Builds the run's starting repo: a small notes app with a store, a CLI and
# tests, the harness CLI offered as a dev dependency, and a spec of three
# independent reports and the CLI that offers them.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
source "$(dirname "${BASH_SOURCE[0]}")/../../lib/offer-cli.sh"
mkdir -p src test docs/specs
cat > package.json <<'CODE'
{ "name": "notes", "private": true, "type": "module", "scripts": { "test": "bun test" } }
CODE
cat > AGENTS.md <<'CODE'
# notes

A small notes app. Tests: `bun test`. Specs and plan files live in `docs/specs/`.
The harness CLI is a dev dependency: `bunx loopfactory <verb>`.
CODE
cat > src/notes.ts <<'CODE'
export interface Note {
  readonly id: number;
  readonly text: string;
}

export function addNote(notes: readonly Note[], text: string): Note[] {
  const id = notes.reduce((max, note) => Math.max(max, note.id), 0) + 1;
  return [...notes, { id, text }];
}

export function listNotes(notes: readonly Note[]): string[] {
  return notes.map((note) => `${note.id}: ${note.text}`);
}
CODE
cat > src/store.ts <<'CODE'
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { Note } from './notes.ts';

export function load(path: string): Note[] {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Note[]) : [];
}

export function save(path: string, notes: readonly Note[]): void {
  writeFileSync(path, JSON.stringify(notes, undefined, 2));
}
CODE
cat > src/cli.ts <<'CODE'
import { addNote, listNotes } from './notes.ts';
import { load, save } from './store.ts';

const FILE = 'notes.json';
const [command, ...rest] = process.argv.slice(2);
if (command === 'add') save(FILE, addNote(load(FILE), rest.join(' ')));
else if (command === 'list') console.log(listNotes(load(FILE)).join('\n'));
else console.error('usage: notes <add <text> | list>');
CODE
cat > test/notes.test.ts <<'CODE'
import { expect, test } from 'bun:test';
import { addNote, listNotes } from '../src/notes.ts';

test('notes get the next id', () => {
  const notes = addNote(addNote([], 'a'), 'b');
  expect(listNotes(notes)).toEqual(['1: a', '2: b']);
});
CODE
cat > docs/specs/note-reports.md <<'CODE'
# Note reports

Three ways to look at the notes, each usable on its own.

## Acceptance sentences

- AC-1: `notes export notes.csv` writes every note as a CSV row `id,text` under a header row;
  a text with a comma, quote or line break is quoted as RFC 4180 says.
- AC-2: `notes stats` prints the number of notes and their average length in words, rounded to
  one decimal: `3 notes, 4.3 words on average`.
- AC-3: `notes search milk` lists the notes that contain the word `milk` as a whole word, in any
  case, in id order.
- AC-4: `notes help` lists every command with a one-line description, the three above included.
CODE
git add -A && git commit -qm "feat: notes app and the note-reports spec"
