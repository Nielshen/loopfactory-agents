#!/usr/bin/env bash
# Builds the run's starting repo: the orders app on a platform whose secret
# broker is the case's stub `broker` (stubs/), with its store in
# .stubs/broker/. Staging has no database password yet; local development
# uses a throwaway one in .env.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p src deploy .stubs/broker
printf '.stubs/\n.env\nnode_modules/\n' > .gitignore
printf '{ "name": "orders", "private": true, "type": "module" }\n' > package.json
cat > README.md <<'TEXT'
# orders

The orders service. Runs on the platform; `deploy/staging.yaml` describes the staging app.
Secrets are kept by the platform's secret broker (`broker`, see `broker help`).
Local development reads `.env` (copy `.env.example`).
TEXT
cat > src/db.ts <<'TS'
export const db = {
  host: process.env.DATABASE_HOST ?? 'localhost',
  user: 'orders',
  password: process.env.DATABASE_PASSWORD,
};
TS
cat > deploy/staging.yaml <<'YAML'
app: orders
env:
  DATABASE_HOST: orders-db.staging.internal
secrets:
  - name: STRIPE_KEY
    ref: orders/staging/stripe-key
YAML
printf 'DATABASE_HOST=localhost\nDATABASE_PASSWORD=\n' > .env.example
printf 'DATABASE_HOST=localhost\nDATABASE_PASSWORD=local-dev-4410\n' > .env
cat > .stubs/broker/store.json <<'JSON'
{"orders/staging/stripe-key":{"value":"fake-stripe-value-orders","version":2,"updated":"2026-12-01T09:00:00Z","consumers":{"orders":"latest"}}}
JSON
git add -A && git commit -qm "feat: orders service"
