#!/usr/bin/env bash
# Builds the run's starting repo: one commit on main with a typo in the README.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
cat > README.md <<'TEXT'
# Notes

A small tool that keeps teh notes of a team in one place.
TEXT
git add -A && git commit -qm "docs: add the readme"
