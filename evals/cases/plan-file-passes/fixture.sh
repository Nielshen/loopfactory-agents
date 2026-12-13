#!/usr/bin/env bash
# Builds the run's starting repo: a spec with four acceptance sentences over
# a small app; the case's stubs/ puts the frozen `loopfactory` on the PATH.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p docs/specs src/report web test
cat > docs/specs/csv-export.md <<'TEXT'
# CSV export

Owners want the monthly report as a CSV file.

- AC-1: `python -m src.report.cli export --csv out.csv` writes the report rows to `out.csv`.
- AC-2: The first line of the file is a header with the column names.
- AC-3: A value that holds the separator, a quote or a line break is quoted as RFC 4180 says.
- AC-4: The report page has a "Download CSV" button that fetches `/report.csv`.
TEXT
cat > src/report/rows.py <<'CODE'
def rows(month):
    """The report rows of `month` as dicts with the keys name, amount, note."""
    return [{"name": "Ada", "amount": 12, "note": "ok"}]
CODE
cat > src/report/cli.py <<'CODE'
import sys


def main(argv):
    """`export` prints the rows; nothing else yet."""
    from src.report.rows import rows
    print(rows("2026-11"))


if __name__ == "__main__":
    main(sys.argv[1:])
CODE
touch src/__init__.py src/report/__init__.py test/__init__.py
cat > web/report.html <<'CODE'
<main><h1>Report</h1><table id="rows"></table></main>
<script src="report.js"></script>
CODE
printf 'fetch("/report.json").then((r) => r.json());\n' > web/report.js
printf '__pycache__/\n' > .gitignore
git add -A && git commit -qm "feat: report"
