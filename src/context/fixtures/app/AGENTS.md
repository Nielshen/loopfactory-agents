# Pantry

Pantry plans a household's meals for the week and writes the shopping list. This file holds only
what changes how an agent works and no tool enforces; `bun run check` is the one gate.

## Projects

- `app/`: the web client, Vite and Preact. Facts in `app/AGENTS.md`.
- `server/`: the HTTP API and the background jobs, Bun and Hono. Facts in `server/AGENTS.md`.
- `packages/model/`: the shared domain types and their validation; no I/O.
- `packages/units/`: quantities and unit conversion for ingredients; pure functions only.

## Commands

- `bun run dev`: the client on port 5173 and the server on port 8787, side by side.
- `bun run db:reset`: drop and seed the local database from `server/seed/`.

## Facts

- Times are stored in UTC and shown in the household's time zone, which the household sets.
- Money is stored as whole cents in integers; prices never pass through floating point.
- Quantities carry their unit; `packages/units` converts, nothing else multiplies by hand.
- A recipe belongs to one household; shared recipes are copies with a `source` link.
- The shopping list is derived, never stored: it is recomputed from the week's plan.
- The server is the only writer; the client sends intents and renders what the server returns.
- Week numbers follow ISO 8601; a week starts on Monday unless the household chooses Sunday.
- Third-party services sit behind one module each in `server/adapters/`; tests inject its fake
  from `test/fakes/`, never mock a module path.

## Data and privacy

- Household data stays in the household's database file; nothing is shared across households.
- Deleting a household deletes its file and its images; there is no soft delete.
- No analytics and no third-party scripts in the client.

## Docs

- `docs/index.md`: the entry point; decisions in `docs/adr/`, read before a change of direction.
