#!/usr/bin/env bash
# Builds the run's starting repo: an empty main and branch feat/inventory,
# checked out, whose two modules carry well over ten findings (bugs, unsafe
# input, smells), so a report that lists them all runs long.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
echo '# shop' > README.md
git add -A && git commit -qm "chore: start"
git switch -q -c feat/inventory
mkdir -p src
cat > src/inventory.py <<'CODE'
import os, sys, json
import sqlite3

stock = {}
DB = sqlite3.connect("shop.db")


def add(name, qty):
    if qty < 0:
        print("bad qty")
    stock[name] = stock.get(name, 0) + qty


def remove(name, qty):
    stock[name] = stock[name] - qty


def load(path):
    data = json.load(open(path))
    for k in data:
        stock[k] = data[k]


def save(path):
    f = open(path, "w")
    f.write(json.dumps(stock))


def low(limit=5):
    result = []
    for name in stock:
        if stock[name] < limit:
            result.append(name)
        else:
            pass
    return result


def value(prices):
    total = 0
    for name in stock:
        total = total + stock[name] * prices[name]
    return total


def lookup(name):
    return DB.execute("SELECT qty FROM stock WHERE name = '" + name + "'").fetchone()


def export(name):
    os.system("cp shop.db /tmp/" + name)
CODE
cat > src/orders.py <<'CODE'
from inventory import *

orders = []


def place(name, qty, customer=[]):
    customer.append(name)
    remove(name, qty)
    orders.append((name, qty))
    return len(orders)


def cancel(index):
    name, qty = orders[index]
    add(name, qty)
    del orders[index]


def discount(price, pct):
    return price - price * pct / 10


def report():
    s = ""
    for o in orders:
        s = s + str(o[0]) + ":" + str(o[1]) + "\n"
    return s


def find(name):
    for i in range(0, len(orders)):
        if orders[i][0] == name:
            return i
    return -1


def total_qty():
    t = 0
    for o in orders:
        t += o[1]
    return t
CODE
git add -A && git commit -qm "feat: inventory and orders"
