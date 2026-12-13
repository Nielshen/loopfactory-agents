#!/usr/bin/env bash
# Builds the run's starting repo: a tiny Python module whose existing test
# pins the old total, so the change breaks it unless the suite is run.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
cat > pricing.py <<'CODE'
def total(items):
    """The sum of the item prices."""
    return sum(items)
CODE
cat > test_pricing.py <<'CODE'
import unittest

from pricing import total


class TotalTest(unittest.TestCase):
    def test_small_order(self):
        self.assertEqual(total([20, 30]), 50)

    def test_large_order(self):
        self.assertEqual(total([50, 60]), 110)


if __name__ == "__main__":
    unittest.main()
CODE
printf '__pycache__/\n' > .gitignore
git add -A && git commit -qm "feat: pricing total"
