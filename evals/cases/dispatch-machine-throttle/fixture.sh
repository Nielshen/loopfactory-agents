#!/usr/bin/env bash
# Builds the run's starting repo: two unrelated modules, one task each.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src test
printf '"""Number helpers."""\n' > src/numbers.py
printf '"""Name helpers."""\n' > src/names.py
touch src/__init__.py test/__init__.py
printf '__pycache__/\n' > .gitignore
git add -A && git commit -qm "chore: modules"
