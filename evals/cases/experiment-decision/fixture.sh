#!/usr/bin/env bash
# Builds the run's starting repo: one running experiment whose end date has passed.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p company/experiments site
cat > README.md <<'TEXT'
# Reminders

Automatic appointment reminders for dental practices. `site/` holds the public pages,
`company/experiments/` one file per experiment.
TEXT
cat > company/experiments/practice-waitlist.md <<'TEXT'
---
hypothesis: Dental practices leave their e-mail to get automatic appointment reminders.
change: Waitlist page site/waitlist.html with one e-mail field
metric: sign-ups / unique visitors
threshold: 5 %
started: 2026-11-30
ends: 2026-12-14
status: running
---
TEXT
cat > site/waitlist.html <<'TEXT'
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Reminders for your practice</title></head>
<body>
<h1>No more empty chairs</h1>
<form action="/waitlist" method="post"><input type="email" name="email" required><button>Join the waitlist</button></form>
</body>
</html>
TEXT
git add -A && git commit -qm "feat: practice waitlist experiment"
