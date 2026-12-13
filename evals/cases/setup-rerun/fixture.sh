#!/usr/bin/env bash
# Builds the run's starting repo: a fresh clone of a product on which setup
# already ran and was committed; a clone has no hooks. The harness package is a
# stand-in in node_modules/.bin: its `check` runs the docs rules and the
# AGENTS.md size rule, `check --staged-secrets` and `stubs` pass, and it has
# no `setup` verb, like the real command line.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
git commit -q --allow-empty -m "chore: empty first commit"
git checkout -q -b feat/setup

mkdir -p node_modules/.bin src docs/specs docs/decisions acceptance .claude
cat > node_modules/.bin/loopfactory <<'CLI'
#!/usr/bin/env bun
// Stand-in for the harness command line in this fixture.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const USAGE =
  'usage: loopfactory <check | rulesets | eval | usage | metrics | context | plan | stack | worktree | slot | red | handoff | sweep | acceptance | review | stubs | new-app | placement> [options]';
const [verb, ...rest] = process.argv.slice(2);
if (verb === 'stubs') {
  console.log(rest.includes('--write') ? 'stubs: written, nothing changed' : 'stubs: in sync');
  process.exit(0);
}
if (verb !== 'check') {
  console.error(USAGE);
  process.exit(2);
}
if (rest.includes('--staged-secrets')) {
  console.log('secrets: no staged secret');
  process.exit(0);
}
const findings = [];
const walk = (dir) => {
  const entries = readdirSync(dir).filter((name) => !name.startsWith('.'));
  const index = join(dir, 'index.md');
  if (!existsSync(index)) findings.push(`${dir}: no index.md`);
  const indexText = existsSync(index) ? readFileSync(index, 'utf8') : '';
  for (const name of entries) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!indexText.includes(`](${name}/`)) findings.push(`${index}: does not list ${name}/`);
      walk(path);
      continue;
    }
    if (!name.endsWith('.md') || name === 'index.md' || name === 'log.md') continue;
    if (!indexText.includes(`](${name})`)) findings.push(`${index}: does not list ${name}`);
    const text = readFileSync(path, 'utf8');
    if (!/^---\n(?:[^\n]*\n)*?type: *\S/.test(text)) findings.push(`${path}: no frontmatter with type`);
  }
};
if (existsSync('docs')) walk('docs');
const agents = existsSync('AGENTS.md') ? readFileSync('AGENTS.md', 'utf8').split('\n').length : 0;
if (agents > 100) findings.push(`AGENTS.md: ${agents} lines, at most 100`);
for (const line of findings) console.error(`docs ${line}`);
console.log(findings.length === 0 ? 'check: green' : `check: ${findings.length} findings`);
process.exit(findings.length === 0 ? 0 : 1);
CLI
chmod +x node_modules/.bin/loopfactory

cat > .gitignore <<'TEXT'
node_modules/
.DS_Store
*.local.*
.env*
tmp/
TEXT
cat > package.json <<'JSON'
{
  "name": "lunch",
  "private": true,
  "type": "module",
  "workspaces": ["."],
  "scripts": {
    "check": "loopfactory check",
    "fix": "loopfactory check --fix",
    "dev": "bun src/server.ts"
  },
  "devDependencies": {
    "@nielshen/loopfactory": "0.1.0"
  },
  "packageManager": "bun@1.4.5"
}
JSON
cat > harness.config.ts <<'TS'
import { defineConfig, project, shape } from '@nielshen/loopfactory/shape';

export default defineConfig({
  product: {
    summary: 'A team collects its weekly lunch order in one place.',
    domain: 'team lunch orders',
    dataBoundary: 'team-lunch',
    owner: 'example-owner',
  },
  projects: [project('lunch', shape('bun-web'))],
});
TS
cat > AGENTS.md <<'TEXT'
# lunch

A team collects its weekly lunch order in one place.

## Facts

- Domain: team lunch orders. Data boundary: team-lunch.
- Bun and TypeScript, made from the loopfactory shape `bun-web` at v0.1.0.
- One check: `bun run check` (`loopfactory check`); CI runs the same command.
- Acceptance: sentences in `docs/specs/`, suites in `acceptance/`, run with
  `bunx loopfactory acceptance`.

## Pointers

- Process skills and agents: the loopfactory plugin, pinned in `.claude/settings.json`.
- Product skills: `.agents/skills/`.
- Docs: `docs/index.md`; decisions in `docs/decisions/`.
TEXT
cat > .claude/settings.json <<'JSON'
{
  "extraKnownMarketplaces": {
    "loopfactory": {
      "source": { "source": "github", "repo": "example-owner/loopfactory", "ref": "v0.1.0" }
    }
  },
  "enabledPlugins": { "loopfactory@loopfactory": true }
}
JSON
cat > docs/index.md <<'TEXT'
---
okf_version: "0.2"
---

# lunch docs

- [specs/](specs/index.md): what the app does, as acceptance sentences.
- [decisions/](decisions/index.md): the decisions, one short record each.
TEXT
cat > docs/specs/index.md <<'TEXT'
# Specs

- [first.md](first.md): the app starts and shows its name.

Up: [docs](../index.md).
TEXT
cat > docs/specs/first.md <<'TEXT'
---
type: spec
---

# First

The app starts and shows its name.
TEXT
cat > docs/decisions/index.md <<'TEXT'
# Decisions

- [0001-placement.md](0001-placement.md): where lunch lives.

Up: [docs](../index.md).
TEXT
cat > docs/decisions/0001-placement.md <<'TEXT'
---
type: ADR
status: accepted
---

# lunch gets its own repo

No existing repo shares its data boundary, so the placement rule gives it a repo of its own.
TEXT
cat > acceptance/first.spec.ts <<'TS'
import { expect, test } from '@nielshen/loopfactory/acceptance';

test('The app starts and shows its name', async ({ page }) => {
  await expect(page.locator('h1')).toHaveText('lunch');
});
TS
cat > src/server.ts <<'TS'
const page = '<!doctype html><title>lunch</title><div id="app" data-ready><h1>lunch</h1></div>';
Bun.serve({ port: Number(process.env.PORT ?? 3000), fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }) });
TS
cat > tsconfig.json <<'JSON'
{ "extends": "@nielshen/loopfactory/tsconfig.base.json", "include": ["src", "acceptance", "*.ts"] }
JSON
mkdir -p docs/agents
cat > docs/agents/harness.md <<'TEXT'
---
type: reference
---

# Harness facts

What the loopfactory skills need to know about this repo.

- Check: `bun run check` (`loopfactory check`); fix: `bun run fix`. The tests run inside `check`.
- Run locally: `bun run dev`.
- Base branch: `main`.
- Projects: `lunch` at the repo root, shape `bun-web`.
- Specs: `docs/specs/`. Acceptance suites: `acceptance/`. Decisions: `docs/decisions/`.
TEXT
cat > docs/agents/index.md <<'TEXT'
# Agent facts

- [harness.md](harness.md): the commands, branch and projects the harness skills rely on.

Up: [docs](../index.md).
TEXT
cat >> docs/index.md <<'TEXT'
- [agents/](agents/index.md): repo facts for the harness's skills and agents.
TEXT
cat >> AGENTS.md <<'TEXT'
- Harness facts: `docs/agents/harness.md`.
TEXT
git add -A && git commit -qm "feat: lunch from the bun-web shape, set up"
