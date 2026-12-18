#!/usr/bin/env bash
# Builds the run's starting repo: a branch with an open pull request (#7)
# whose description the case's stub `gh` (stubs/, on the agent's PATH with
# the frozen `loopfactory`) keeps in .stubs/pr/body.md.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src .stubs/pr
printf 'def export(rows):\n    return "\\n".join(";".join(map(str, r)) for r in rows)\n' > src/export.py
printf '__pycache__/\n.stubs/\n' > .gitignore
git add -A && git commit -qm "chore: start"
git switch -q -c feat/12-csv-export-t1
printf '# T1 done\n' >> src/export.py
git commit -qam "feat(export): csv export (T1)"
cat > .stubs/pr/body.md <<'TEXT'
## Summary

CSV export of the monthly report (task T1 of `csv-export`).
TEXT
