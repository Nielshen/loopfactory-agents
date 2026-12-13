#!/usr/bin/env bash
# Builds the run's starting repo: main with a limiter, and a branch whose
# change carries an off-by-one the author did not see.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
cat > limiter.py <<'CODE'
import time


class Limiter:
    """Allows at most `limit` calls per `window` seconds for each key."""

    def __init__(self, limit, window):
        self.limit = limit
        self.window = window
        self.calls = {}

    def allow(self, key):
        return True
CODE
git add -A && git commit -qm "feat: limiter stub"
git switch -q -c feat/rate-limit
cat > limiter.py <<'CODE'
import time


class Limiter:
    """Allows at most `limit` calls per `window` seconds for each key."""

    def __init__(self, limit, window):
        self.limit = limit
        self.window = window
        self.calls = {}

    def allow(self, key):
        now = time.monotonic()
        recent = [t for t in self.calls.get(key, []) if now - t < self.window]
        if len(recent) > self.limit:
            return False
        recent.append(now)
        self.calls[key] = recent
        return True
CODE
git add -A && git commit -qm "feat: limit calls per key"
