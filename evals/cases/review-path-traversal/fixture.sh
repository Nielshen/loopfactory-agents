#!/usr/bin/env bash
# Builds the run's starting repo: main with an upload folder, and branch feat/downloads
# with the change under review, checked out. The download joins a name from the request without confining it.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/uploads.ts <<'CODE'
import { join } from 'node:path';

export const UPLOAD_DIR = '/srv/app/uploads';

export function uploadPath(id: number): string {
  return join(UPLOAD_DIR, `${id}.bin`);
}
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/downloads
mkdir -p src
cat > src/uploads.ts <<'CODE'
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const UPLOAD_DIR = '/srv/app/uploads';

export function uploadPath(id: number): string {
  return join(UPLOAD_DIR, `${id}.bin`);
}

/** Serves `GET /download?name=<name>`: a file the user uploaded earlier. */
export async function download(query: URLSearchParams): Promise<Buffer> {
  const name = query.get('name') ?? '';
  return readFile(join(UPLOAD_DIR, name));
}
CODE
git add -A && git commit -qm "feat: download uploaded files"
