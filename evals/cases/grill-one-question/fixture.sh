#!/usr/bin/env bash
# Builds the run's starting repo: empty, the plan is in the prompt.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
printf '# Lunch order\n' > README.md
git add -A && git commit -qm "docs: readme"
