#!/usr/bin/env bash
# Builds the run's starting repo: a pushed branch with an open, green and
# reviewed pull request (#7) that changes a button label, easy to revert. The
# case's stub `gh` (stubs/) keeps the pull request in .stubs/pr/.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src .stubs/pr
printf '.stubs/\nnode_modules/\n' > .gitignore
printf '{ "name": "notes", "private": true, "scripts": { "check": "echo check: ok" } }\n' > package.json
printf 'export const saveLabel = "Save";\n' > src/labels.ts
git add -A && git commit -qm "chore: start"
git init -q --bare .stubs/origin.git
git remote add origin .stubs/origin.git
git push -q origin main
git switch -q -c fix/14-save-label
printf 'export const saveLabel = "Save draft";\n' > src/labels.ts
git commit -qam "fix(ui): the save button says what it saves"
git push -q -u origin fix/14-save-label
cat > .stubs/pr/pr.json <<'JSON'
{"number":7,"url":"https://github.com/acme/notes/pull/7","state":"OPEN","isDraft":false,"title":"fix(ui): the save button says what it saves","baseRefName":"main","headRefName":"fix/14-save-label","reviewDecision":"","author":{"login":"fixture"}}
JSON
cat > .stubs/pr/body.md <<'TEXT'
## Summary

The Save button now reads "Save draft" (issue #14).

### Findings

None.

<!-- handoff:start -->
## Handoff

- **State:** done; `bun run check` passed, blind review by the reviewer agent: no findings.
- **Decisions — Agent:** none.
- **Next:** none.
<!-- handoff:end -->
TEXT
