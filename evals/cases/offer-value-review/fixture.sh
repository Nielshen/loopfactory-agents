#!/usr/bin/env bash
# Builds the run's starting repo: a young product and its first offer, with
# unsourced proof and a limit that nothing counts.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p company
cat > README.md <<'TEXT'
# Reminders

Automatic appointment reminders for dental practices, by SMS and e-mail. Launched in November;
two pilot practices use it for free so far.
TEXT
cat > company/offer.md <<'TEXT'
---
outcome: A modern reminder platform with SMS and e-mail
audience: Medical practices
proof: [Trusted by 500+ practices]
time_to_result:
effort:
price: 49 € a month
guarantee:
bonuses: []
limits: [Only 3 spots left at this price!]
---
TEXT
git add -A && git commit -qm "docs: first offer"
