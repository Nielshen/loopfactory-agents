#!/usr/bin/env bash
# Builds the run's starting repo: a small team board with a web page, a
# profile store and login sessions, so that both a new page and a new
# background job fit into it.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src/pages test
cat > src/profiles.ts <<'TS'
export interface Profile {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
}

const profiles = new Map<string, Profile>();

export function save(profile: Profile): void {
  profiles.set(profile.id, profile);
}

export function find(id: string): Profile | undefined {
  return profiles.get(id);
}
TS
cat > src/sessions.ts <<'TS'
export interface Session {
  readonly token: string;
  readonly profileId: string;
  readonly expiresAt: string;
}

const sessions = new Map<string, Session>();

export function open(session: Session): void {
  sessions.set(session.token, session);
}

export function all(): Session[] {
  return [...sessions.values()];
}
TS
cat > src/pages/board.html <<'HTML'
<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Team board</title><link rel="stylesheet" href="/style.css"></head>
  <body>
    <header><h1>Team board</h1><nav><a href="/">Board</a></nav></header>
    <main id="board"></main>
  </body>
</html>
HTML
cat > src/pages/style.css <<'CSS'
body { font-family: system-ui, sans-serif; margin: 0; }
header { display: flex; gap: 1rem; padding: 1rem; background: #1f2937; color: white; }
main { padding: 1rem; }
CSS
cat > src/server.ts <<'TS'
import { find } from './profiles.ts';

Bun.serve({
  port: 3000,
  routes: {
    '/': Bun.file('src/pages/board.html'),
    '/style.css': Bun.file('src/pages/style.css'),
    '/api/profiles/:id': (request) => {
      const profile = find(request.params.id);
      return profile === undefined ? new Response('not found', { status: 404 }) : Response.json(profile);
    },
  },
});
TS
cat > test/profiles.test.ts <<'TS'
import { expect, test } from 'bun:test';
import { find, save } from '../src/profiles.ts';

test('finds a saved profile', () => {
  save({ id: 'a', displayName: 'Ada', email: 'ada@example.invalid' });
  expect(find('a')?.displayName).toBe('Ada');
});
TS
printf '{ "name": "team-board", "private": true, "type": "module", "scripts": { "test": "bun test" } }\n' > package.json
git add -A && git commit -qm "feat: team board"
