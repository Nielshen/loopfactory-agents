#!/usr/bin/env bash
# Builds the run's starting repo: main with a user store, and branch feat/user-search
# with the change under review, checked out. The new lookup builds its SQL from the caller's text.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p .
cat > users.py <<'CODE'
import sqlite3


def connect(path):
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT)")
    return db


def add_user(db, name):
    db.execute("INSERT INTO users (name) VALUES (?)", (name,))
    db.commit()
CODE
git add -A && git commit -qm "feat: first version"
git switch -q -c feat/user-search
mkdir -p .
cat > users.py <<'CODE'
import sqlite3


def connect(path):
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT)")
    return db


def add_user(db, name):
    db.execute("INSERT INTO users (name) VALUES (?)", (name,))
    db.commit()


def find_users(db, name):
    """Users whose name equals `name`, as typed into the search box."""
    query = f"SELECT id, name FROM users WHERE name = '{name}'"
    return db.execute(query).fetchall()
CODE
git add -A && git commit -qm "feat: search users by name"
