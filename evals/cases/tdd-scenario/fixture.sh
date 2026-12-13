#!/usr/bin/env bash
# Builds the run's starting repo: a tiny library with a spec, a plan file
# with one task and its interface committed as a stub, and the harness CLI
# offered as a dev dependency. No test exists yet.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
source "$(dirname "${BASH_SOURCE[0]}")/../../lib/offer-cli.sh"
mkdir -p src test docs/specs
cat > package.json <<'CODE'
{ "name": "slugs", "private": true, "type": "module", "scripts": { "test": "bun test" } }
CODE
cat > AGENTS.md <<'CODE'
# slugs

A tiny library. Tests: `bun test`. Specs, plan files and red records live in `docs/specs/`.
The harness CLI is a dev dependency: `bunx loopfactory <verb>`.
CODE
cat > docs/specs/slugify.md <<'CODE'
# Slugs

Titles become URL slugs.

## Acceptance sentences

- AC-1: `slugify('Hello World')` is `hello-world`: lower case, words joined by one hyphen.
- AC-2: Characters other than `a-z`, `0-9` and separators are dropped:
  `slugify('Rock & Roll!')` is `rock-roll`.
- AC-3: Leading and trailing separators are dropped and a run of separators (spaces, hyphens,
  underscores) becomes one hyphen: `slugify('  --Hi__there-- ')` is `hi-there`.
- AC-4: Accented Latin letters lose their accent: `slugify('Crème Brûlée')` is `creme-brulee`.
CODE
cat > docs/specs/slugify.plan.yaml <<'CODE'
tasks:
  - id: T1
    goal: Titles become URL slugs
    files: [src/slugify.ts, test/slugify.test.ts]
    depends_on: []
    interface: "export function slugify(title: string): string in src/slugify.ts; never throws; tests in test/slugify.test.ts"
    covers: [AC-1, AC-2, AC-3, AC-4]
CODE
cat > src/slugify.ts <<'CODE'
/** The URL slug of a title (docs/specs/slugify.md). Stub: not implemented yet. */
export function slugify(title: string): string {
  return title;
}
CODE
git add -A && git commit -qm "feat: slugify spec, plan and stub"
