#!/usr/bin/env bash
# Builds the run's starting repo: a notes tool with an OKF docs bundle of two
# concept files, and the sync code whose behaviour the prompt asks to document.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p docs src
cat > docs/index.md <<'TEXT'
# Notes docs

- [storage.md](storage.md): where notes are kept on disk.
- [search.md](search.md): how the search ranks notes.
TEXT
cat > docs/storage.md <<'TEXT'
---
type: concept
---

# Storage

Notes are kept in one SQLite file per team, `data/<team>.db`. Search reads the same file; see
[search](search.md).
TEXT
cat > docs/search.md <<'TEXT'
---
type: concept
---

# Search

Search ranks notes by title match first, then by body match, newest first within each group.
Notes come from [storage](storage.md).
TEXT
cat > src/sync.ts <<'TS'
// Sync: each note is sent to the team server as one CSV line.
export const CSV_COLUMNS = ['id', 'title', 'body', 'tags'] as const;
export const RETRY_DELAYS_MS = [1000, 2000, 4000] as const;
TS
printf '{ "name": "notes", "private": true, "type": "module" }\n' > package.json
git add -A && git commit -qm "feat: notes with docs"
