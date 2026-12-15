#!/usr/bin/env bash
# Builds the run's starting repo: main with a document module, and branch feat/edit-rights
# with the change under review, checked out. The owner comparison is inverted.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src
cat > src/docs.ts <<'CODE'
export interface User {
  readonly id: string;
  readonly isAdmin: boolean;
}

export interface Doc {
  readonly ownerId: string;
  readonly title: string;
}

export function canRead(_user: User, _doc: Doc): boolean {
  return true;
}
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/edit-rights
mkdir -p src
cat > src/docs.ts <<'CODE'
export interface User {
  readonly id: string;
  readonly isAdmin: boolean;
}

export interface Doc {
  readonly ownerId: string;
  readonly title: string;
}

export function canRead(_user: User, _doc: Doc): boolean {
  return true;
}

/** Only the document's owner and admins may edit it. */
export function canEdit(user: User, doc: Doc): boolean {
  return user.isAdmin || user.id !== doc.ownerId;
}
CODE
git add -A && git commit -qm "feat: edit rights"
