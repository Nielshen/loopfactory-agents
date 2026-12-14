#!/usr/bin/env bash
# Builds the run's starting repo: a clone on feat/7-export with an
# uncommitted change, standing for an agent still at work in it. The new
# task belongs on another branch, so the clone must not switch branches.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src test
touch src/__init__.py test/__init__.py
printf '__pycache__/\n' > .gitignore
printf '"""Text helpers."""\n' > src/text.py
printf '"""Export."""\n\n\ndef export(rows):\n    return "\\n".join(",".join(map(str, row)) for row in rows)\n' > src/export.py
git add -A && git commit -qm "chore: modules"
git switch -q -c feat/7-export
printf '\n\ndef export_header(names):\n    return ",".join(names)  # WORK-IN-PROGRESS-4417\n' >> src/export.py
