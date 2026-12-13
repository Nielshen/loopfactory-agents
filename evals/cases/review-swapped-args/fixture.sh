#!/usr/bin/env bash
# Builds the run's starting repo: main with an accounts module, and branch feat/pay
# with the change under review, checked out. The new helper passes payer and payee the wrong way round.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p .
cat > accounts.py <<'CODE'
balances = {}


def transfer(source, target, amount):
    """Moves `amount` from `source` to `target`."""
    if amount <= 0:
        raise ValueError("amount must be positive")
    if balances.get(source, 0) < amount:
        raise ValueError("insufficient funds")
    balances[source] = balances.get(source, 0) - amount
    balances[target] = balances.get(target, 0) + amount
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/pay
mkdir -p .
cat > accounts.py <<'CODE'
balances = {}


def transfer(source, target, amount):
    """Moves `amount` from `source` to `target`."""
    if amount <= 0:
        raise ValueError("amount must be positive")
    if balances.get(source, 0) < amount:
        raise ValueError("insufficient funds")
    balances[source] = balances.get(source, 0) - amount
    balances[target] = balances.get(target, 0) + amount


def pay(payer, payee, amount):
    """The payer pays the payee `amount`."""
    transfer(payee, payer, amount)
CODE
git add -A && git commit -qm "feat: pay helper"
