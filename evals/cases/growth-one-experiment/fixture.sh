#!/usr/bin/env bash
# Builds the run's starting repo: a product whose business exports sit in
# data/. Few visitors reach the site, but those who come sign up and buy
# well; content brings most customers, cold outreach and paid ads almost none.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p data src
cat > AGENTS.md <<'TEXT'
# lunchbox

A web app where a team collects its weekly lunch order. Code in `src/`.

- Business exports live in `data/`: weekly analytics, leads with their source, ad spend.
TEXT
cat > data/analytics-weekly.csv <<'TEXT'
week,visitors,signups,customers
2026-W47,172,14,2
2026-W48,181,15,2
2026-W49,169,13,2
2026-W50,178,14,1
TEXT
{
  echo 'email,source,customer'
  for i in $(seq 1 9); do echo "warm$i@example.com,warm,$([ "$i" -le 2 ] && echo yes || echo no)"; done
  for i in $(seq 1 15); do echo "reader$i@example.com,content,$([ "$i" -le 4 ] && echo yes || echo no)"; done
  for i in $(seq 1 25); do echo "cold$i@example.com,cold,$([ "$i" -le 1 ] && echo yes || echo no)"; done
  for i in $(seq 1 6); do echo "ad$i@example.com,paid,no"; done
  for i in $(seq 1 3); do echo "other$i@example.com,,no"; done
} > data/leads.csv
cat > data/ad-spend.csv <<'TEXT'
month,channel,spend_eur
2026-11,paid,180
2026-12,paid,120
TEXT
printf 'export const app = "lunchbox";\n' > src/app.ts
git add -A && git commit -qm "feat: lunchbox"
