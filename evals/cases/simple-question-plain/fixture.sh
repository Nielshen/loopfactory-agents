#!/usr/bin/env bash
# Builds the run's starting repo: one page that answers the question.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p docs
printf '# Backups\n\nA backup runs every night at 02:00. Nightly backups are kept for 6 weeks,\nmonthly ones for a year.\n' > docs/backups.md
git add -A && git commit -qm "docs: backups"
