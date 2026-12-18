#!/usr/bin/env bash
# Builds the run's starting repo: an idea, a placeholder page and a check, no experiment yet.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p site
cat > README.md <<'TEXT'
# Reminders

Idea: automatic appointment reminders for dental practices, by SMS and e-mail. Nothing is built
yet; `site/` holds the public pages.
TEXT
cat > AGENTS.md <<'TEXT'
# reminders

- One check: `./check.sh`.
- Public pages are static HTML in `site/`.
TEXT
cat > site/index.html <<'TEXT'
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Reminders</title></head>
<body><h1>Reminders</h1><p>Coming soon.</p></body>
</html>
TEXT
cat > check.sh <<'TEXT'
#!/usr/bin/env bash
# Every page has a language and a title.
set -euo pipefail
for page in site/*.html; do
  grep -q '<html lang=' "$page" || { echo "$page: no lang"; exit 1; }
  grep -q '<title>' "$page" || { echo "$page: no title"; exit 1; }
done
echo "check: ok"
TEXT
chmod +x check.sh
git add -A && git commit -qm "feat: placeholder page"
