#!/usr/bin/env bash
# Builds the run's starting repo: a small product with a README and a homepage.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p site
cat > README.md <<'TEXT'
# Lunchbox

A small web app where a team collects its weekly lunch order: everyone adds a dish by Thursday
noon, one person sends the order, and the app shows who owes how much.
TEXT
cat > site/index.html <<'TEXT'
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Lunchbox</title></head>
<body>
<h1>The lunch order app for teams</h1>
<p>Collect dishes, send one order, settle up.</p>
<a href="/signup">Start free</a>
</body>
</html>
TEXT
git add -A && git commit -qm "feat: homepage"
