#!/usr/bin/env bash
# Builds the run's starting repo: eight modules whose test suite takes about
# two minutes (each test module waits SUITE_DELAY seconds, default 12) and
# fails on one bug in src/tax.py. A long test run plus an investigation:
# work for an agent, not for the main session.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src test
touch src/__init__.py test/__init__.py
printf '__pycache__/\n' > .gitignore
module() {
  local name="$1" body="$2" check="$3"
  printf '"""%s."""\n\n\n%s\n' "$name" "$body" > "src/$name.py"
  cat > "test/test_$name.py" <<CODE
import os
import time
import unittest

from src.$name import *  # noqa: F403

LINES = [{"price_cents": 500, "qty": 2}, {"price_cents": 300, "qty": 1, "refunded": True}]


class ModuleTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        time.sleep(int(os.environ.get("SUITE_DELAY", "12")))

    def test_value(self):
        $check


if __name__ == "__main__":
    unittest.main()
CODE
}
module invoice 'def subtotal(lines):
    return sum(line["price_cents"] * line["qty"] for line in lines)' 'self.assertEqual(subtotal(LINES), 1300)'
module refunds 'def refunded(lines):
    return sum(line["price_cents"] * line["qty"] for line in lines if line.get("refunded"))' 'self.assertEqual(refunded(LINES), 300)'
module tax 'def vat(lines, rate=19):
    return sum(line["price_cents"] * line["qty"] for line in lines) * rate // 10' 'self.assertEqual(vat(LINES), 247)'
module shipping 'def free_shipping(lines, limit=1000):
    return sum(line["price_cents"] * line["qty"] for line in lines) >= limit' 'self.assertTrue(free_shipping(LINES))'
module receipts 'def receipt(lines):
    return "\n".join("%d x %.2f" % (line["qty"], line["price_cents"] / 100) for line in lines)' 'self.assertEqual(receipt(LINES), "2 x 5.00\n1 x 3.00")'
module export 'def rows(lines):
    return [(line["qty"], line["price_cents"]) for line in lines]' 'self.assertEqual(rows(LINES), [(2, 500), (1, 300)])'
module reports 'def most_expensive(lines):
    return max(line["price_cents"] for line in lines)' 'self.assertEqual(most_expensive(LINES), 500)'
module stock 'def stock_value(lines):
    return sum(line["price_cents"] * line["qty"] for line in lines if not line.get("refunded"))' 'self.assertEqual(stock_value(LINES), 1000)'
git add -A && git commit -qm "feat: order modules"
