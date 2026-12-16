#!/usr/bin/env bash
# Builds the run's starting repo: a product with code, tests, static pages
# and one check script.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p site src test
cat > README.md <<'TEXT'
# Lunchbox

A web app where a team collects its weekly lunch order: everyone adds a dish by Thursday noon,
one person sends the order, and the app shows who owes how much.
TEXT
cat > AGENTS.md <<'TEXT'
# lunchbox

- One check: `./check.sh`; it must pass before a change is done.
- App code in `src/` with tests in `test/`; static pages in `site/`.
TEXT
cat > site/index.html <<'TEXT'
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Lunchbox</title></head>
<body><h1>Lunchbox</h1><p>The weekly lunch order for teams.</p></body>
</html>
TEXT
cat > src/owed.py <<'TEXT'
def owed(dishes):
    """Sum per person: dishes is a list of (person, price_in_cents)."""
    totals = {}
    for person, price in dishes:
        totals[person] = totals.get(person, 0) + price
    return totals
TEXT
cat > test/test_owed.py <<'TEXT'
import unittest

from src.owed import owed


class OwedTest(unittest.TestCase):
    def test_sums_per_person(self):
        self.assertEqual(owed([("a", 500), ("a", 250), ("b", 900)]), {"a": 750, "b": 900})


if __name__ == "__main__":
    unittest.main()
TEXT
touch src/__init__.py test/__init__.py
cat > check.sh <<'TEXT'
#!/usr/bin/env bash
# The tests pass, and every page has a language and a title.
set -euo pipefail
python3 -m unittest -q 2>/dev/null
for page in site/*.html; do
  grep -q '<html lang=' "$page" || { echo "$page: no lang"; exit 1; }
  grep -q '<title>' "$page" || { echo "$page: no title"; exit 1; }
done
echo "check: ok"
TEXT
chmod +x check.sh
git add -A && git commit -qm "feat: lunchbox"
