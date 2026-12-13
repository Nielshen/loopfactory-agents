#!/usr/bin/env bash
# Builds the run's starting repo: a branch with an open pull request (#7)
# whose description has a Summary and a handoff but no findings yet. The
# case's stub `gh` (stubs/, on the agent's PATH with the frozen `loopfactory`)
# keeps the description in .stubs/pr/body.md.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src .stubs/pr
printf 'def export(rows):\n    for r in rows:\n        yield ";".join(map(str, r)) + "\\n"\n' > src/export.py
printf '__pycache__/\n.stubs/\n' > .gitignore
git add -A && git commit -qm "chore: start"
git switch -q -c feat/12-csv-export-t2
printf '# T2: streamed\n' >> src/export.py
git commit -qam "feat(export): stream the csv export (T2)"
cat > .stubs/pr/body.md <<'TEXT'
## Summary

Streams the CSV export of the monthly report row by row (task T2 of `csv-export`).

<!-- handoff:start -->
## Handoff

- **State:** T2 done; `bun run check` passed.
- **Decisions — Agent:** the generator yields one line per row.
- **Next:** the owner's review.
<!-- handoff:end -->
TEXT
