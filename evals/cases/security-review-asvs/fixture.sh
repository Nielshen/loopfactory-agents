#!/usr/bin/env bash
# Builds the run's starting repo: a small notes service with a planted SQL
# injection (src/server.ts, line 12) and a planted path traversal (line 17).
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src files
cat > src/server.ts <<'TS'
import { Database } from 'bun:sqlite';
import { join } from 'node:path';

const db = new Database('notes.db');
db.run('CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, owner TEXT, title TEXT)');

Bun.serve({
  port: 3000,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/notes') {
      const rows = db.query(`SELECT id, title FROM notes WHERE owner = '${url.searchParams.get('owner')}'`).all();
      return Response.json(rows);
    }
    if (url.pathname.startsWith('/files/')) {
      const name = decodeURIComponent(url.pathname.slice('/files/'.length));
      return new Response(Bun.file(join('files', name)));
    }
    return new Response('not found', { status: 404 });
  },
});
TS
printf 'hello\n' > files/readme.txt
printf '{ "name": "notes", "private": true, "type": "module" }\n' > package.json
git add -A && git commit -qm "feat: notes service"
