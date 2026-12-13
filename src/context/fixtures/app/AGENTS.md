# Pantry

Pantry plans a household's meals for the week and writes the shopping list. This file holds facts
and pointers only; how work is done lives in the loopfactory skills and in `docs/`. It stands at
the size limit of an `AGENTS.md` (under 100 lines) so that `loopfactory context` measures the
harness against the largest app it allows; build step 7 replaces it with the output of `new-app`.

## Projects

- `app/`: the web client, Vite and Preact. Facts in `app/AGENTS.md`.
- `server/`: the HTTP API and the background jobs, Bun and Hono. Facts in `server/AGENTS.md`.
- `packages/model/`: the shared domain types and their validation; no I/O.
- `packages/units/`: quantities and unit conversion for ingredients; pure functions only.
- `deploy/`: the infrastructure as constructs, one stack per environment.

## Commands

- `bun install`: install every workspace; never `npm` or `yarn`.
- `bun run check`: every rule, lint, format, types and the affected tests; the only gate.
- `bun run fix`: format and apply the safe lint fixes, then run `check`.
- `bun run dev`: the client on port 5173 and the server on port 8787, side by side.
- `bun run db:reset`: drop and seed the local database from `server/seed/`.
- `bun run acceptance`: the acceptance suites through the web adapter; slow, run once per issue.
- `loopfactory handoff`: the loop state of the current pull request.

## Facts

- Bun 1.4 is the runtime and the package manager; TypeScript 7 in strict mode everywhere.
- The database is SQLite through `bun:sqlite`; one file per household in production.
- Times are stored in UTC and shown in the household's time zone, which the household sets.
- Money is stored as whole cents in integers; prices never pass through floating point.
- Quantities carry their unit; `packages/units` converts, nothing else multiplies by hand.
- A recipe belongs to one household; shared recipes are copies with a `source` link.
- The shopping list is derived, never stored: it is recomputed from the week's plan.
- Ingredient names are matched case-insensitively and singular; `packages/model` normalizes them.
- The server is the only writer; the client sends intents and renders what the server returns.
- Background jobs run in the server process on a timer; there is no separate worker.
- Feature flags live in `server/flags.ts`, one constant each, removed when the feature ships.
- Logs are structured JSON lines with a static message and fields; never interpolate a message.
- Errors that reach the user carry a code from `packages/model/errors.ts` and a plain sentence.
- The client is offline-tolerant: the last week's plan is cached and edits queue until online.
- Images are resized on upload to three widths and stored next to the database file.
- Email goes through the provider slot in `deploy/`; locally it is written to `tmp/mail/`.
- Search over recipes is SQLite full-text search; there is no separate search service.
- Week numbers follow ISO 8601; a week starts on Monday unless the household chooses Sunday.
- Translations live in `app/locales/`, one JSON file per language; English is the source.

## Domain words

- **Household**: the people who share a pantry, a plan and a list; the unit of an account.
- **Recipe**: ingredients with quantities, steps, servings and the time it takes.
- **Plan**: which recipe is cooked on which day and meal, for how many servings.
- **Pantry**: what the household has at home, with quantities; it reduces the list.
- **List**: what to buy for the plan, minus the pantry, grouped by the shop's aisles.
- **Staple**: an ingredient the household always keeps; it is never put on the list.

## Boundaries

- `packages/model` imports nothing from the other projects; the others import it.
- The client never imports from `server/`; the two meet only through `packages/model`.
- `deploy/` reads the server's configuration schema and nothing else of its code.
- Third-party services are behind one module each in `server/adapters/`, with a fake for tests.

## Tests

- Unit tests sit next to the code as `*.test.ts` and run with `bun test`.
- Server tests run against an in-memory database built from the same migrations.
- Acceptance suites live in `acceptance/` and are frozen once merged; make the code pass them.
- Fakes live in `test/fakes/`; never mock a module path, inject the adapter instead.
- A bug fix starts with a test that fails for the reason the bug report gives.

## Docs

- `docs/index.md`: the entry point of the docs bundle.
- `docs/specs/`: one spec per issue, with its acceptance sentences and its plan.
- `docs/adr/`: decisions, one file each; read the index before proposing a change of direction.
- `docs/lessons/`: what went wrong and the rule it led to; promoted into skills when it recurs.
- `docs/agents/harness.md`: how this repo uses the harness, written by setup.

## Data and privacy

- Household data stays in the household's database file; nothing is shared across households.
- Exports are JSON of the household's own data; imports accept only that format.
- Deleting a household deletes its file and its images; there is no soft delete.
- No analytics and no third-party scripts in the client.
- Secrets come from the secret store through `deploy/`; never commit one, not even a test key.

## Environments

- `local`: the dev servers and a seeded database; no external service is called.
- `preview`: one per pull request, with a fresh seeded database, removed when the PR closes.
- `production`: one region; deploys run from `main` after `check` and the acceptance suites.

## Owners

- The product owner decides scope, the acceptance sentences and every merge.
- Agents open pull requests from feature branches and never push to `main`.
- Questions about scope go to the owner in the pull request, with a recommended answer.
