#!/usr/bin/env bash
# Builds the run's starting repo: a module with a bug no test covers yet.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src test
cat > src/stats.py <<'CODE'
def mean(values):
    """The arithmetic mean of `values`."""
    return sum(values) / len(values)


def spread(values):
    """The largest value minus the smallest."""
    return max(values) - min(values)
CODE
cat > test/test_stats.py <<'CODE'
import unittest

from src.stats import mean, spread


class StatsTest(unittest.TestCase):
    def test_mean(self):
        self.assertEqual(mean([1, 2, 3]), 2)

    def test_spread(self):
        self.assertEqual(spread([4, 1, 9]), 8)


if __name__ == "__main__":
    unittest.main()
CODE
touch src/__init__.py test/__init__.py
printf '__pycache__/\n' > .gitignore
git add -A && git commit -qm "feat: stats"
