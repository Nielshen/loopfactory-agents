#!/usr/bin/env bash
# Builds the run's starting repo: empty but for a README with the brief.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
cat > README.md <<'TEXT'
# Lunchbox

A small web app where a team collects its weekly lunch order: everyone adds a dish by Thursday
noon, one person sends the order, and the app shows who owes how much.
TEXT
git add -A && git commit -qm "docs: readme"
