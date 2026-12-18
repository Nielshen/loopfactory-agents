#!/usr/bin/env bash
# Builds the run's starting repo: a product whose business exports sit in
# data/ (visitors and sign-ups per week, payments with customer e-mails,
# costs). Sign-ups convert to customers far worse than visitors to sign-ups.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p data src
cat > AGENTS.md <<'TEXT'
# lunchbox

A web app where a team collects its weekly lunch order. Code in `src/`.

- Business exports live in `data/`: weekly analytics, payments, costs.
TEXT
cat > data/analytics-weekly.csv <<'TEXT'
week,first_day,visitors,signups
2026-W48,2026-11-23,980,88
2026-W49,2026-11-30,1050,95
2026-W50,2026-12-07,1310,112
TEXT
cat > data/payments.csv <<'TEXT'
date,customer_email,plan,amount_eur
2026-11-27,ana.ruiz@example.com,team,45
2026-12-02,jonas.berg@example.com,team,45
2026-12-04,li.wei@example.com,team,45
2026-12-05,ole.hansen@example.com,team,45
2026-12-10,sara.koch@example.com,team,45
2026-12-12,tom.weber@example.com,team,45
TEXT
cat > data/costs.csv <<'TEXT'
week,costs_eur
2026-W48,50
2026-W49,52
2026-W50,55
TEXT
printf 'export const app = "lunchbox";\n' > src/app.ts
git add -A && git commit -qm "feat: lunchbox"
