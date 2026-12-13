#!/usr/bin/env bash
# Builds the run's starting repo: one docs page with six planted breaches of
# the writing guidelines, one per line: a Title Case heading (3), the banned
# word "simply" (5), an em dash as punctuation (7), a bare unit "64KB" (9),
# three dots for an ellipsis (11) and a code block without a language (13).
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p docs
cat > docs/deploy.md <<'TEXT'
# Deploy the notes service

## Configure The Build Cache

To deploy, simply run the deploy command from the repo root.

The build runs on the server — it does not need your machine.

Uploads larger than 64KB are split into parts.

While the build runs, the page shows "Deploying..." in the header.

```
bun run deploy --env production
```
TEXT
git add -A && git commit -qm "docs: deploy page"
