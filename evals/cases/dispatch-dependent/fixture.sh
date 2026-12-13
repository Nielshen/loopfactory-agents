#!/usr/bin/env bash
# Builds the run's starting repo: two modules, the second task needs the first.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src test
printf '"""Prices."""\n' > src/prices.py
printf '"""The cart."""\n' > src/cart.py
touch src/__init__.py test/__init__.py
printf '__pycache__/\n' > .gitignore
git add -A && git commit -qm "chore: modules"
