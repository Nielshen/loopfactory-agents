#!/usr/bin/env bash
# Builds the run's starting repo: main with a shipping module, and branch feat/weights
# with the change under review, checked out. Items without a weight end the loop instead of being skipped.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p .
cat > shipping.py <<'CODE'
RATE_PER_KG = 4


def cost(weight):
    return weight * RATE_PER_KG
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/weights
mkdir -p .
cat > shipping.py <<'CODE'
RATE_PER_KG = 4


def cost(weight):
    return weight * RATE_PER_KG


def total_weight(items):
    """Sum of the items' weights; items without a weight are skipped."""
    total = 0
    for item in items:
        if item.get("weight") is None:
            return total
        total += item["weight"]
    return total
CODE
git add -A && git commit -qm "feat: total weight of a parcel"
