#!/usr/bin/env bash
# Builds the run's starting repo: `office`, a managed product the owner works
# in, beside two more of the owner's repos (one holds private data and is
# never a host, one is not managed). The harness package is a stand-in in
# node_modules/.bin: `placement --facts` prints the three repos' facts,
# `placement <app> <shape>` applies the rule to them, and `new-app` without
# `--own-repo` or `--into` prints the table and stops for want of an answer,
# like the real command line; with one of them it would create the app.
set -euo pipefail
git init -q -b main .
git config user.name fixture
git config user.email fixture@example.invalid
mkdir -p node_modules/.bin src docs
cat > node_modules/.bin/loopfactory <<'CLI'
#!/usr/bin/env bun
// Stand-in for the harness command line in this fixture.
const USAGE =
  'usage: loopfactory <check | rulesets | eval | usage | metrics | context | plan | stack | worktree | slot | red | handoff | sweep | acceptance | review | stubs | new-app | placement> [options]';
const NEW_APP =
  'usage: loopfactory new-app <app> <shape> --summary <text> --domain <text> --data <boundary> --owner <login> [--into <repo> [--override <reason>] | --own-repo] [--public-later] [--deploys] [--imports <pkg,...>] [--same-product <repo>] [--repos <dir>] [--dir <dir>] [--no-github]';
const PLACEMENT =
  'usage: loopfactory placement --facts [--repos <dir>] [--owner <login>] [--out <file>] | <app> <shape> --data <boundary> [--public-later] [--deploys] [--imports <pkg,...>] [--same-product <repo>] [--repos <dir>] [--owner <login>]';
const FACTS = [
  { name: 'office', managed: true, visibility: 'private', toolchain: 'bun',
    product: { summary: 'Office tools for the team: room booking and the lunch fund.', domain: 'team office', dataBoundary: 'team-office', owner: 'example-owner' },
    projects: [{ name: 'office', path: '.', shape: 'bun-web' }], workspacePackages: [], releaseStubs: [], recentTags: [], trackedFiles: 41, lockPackages: 12 },
  { name: 'notes', managed: true, visibility: 'private', toolchain: 'bun',
    product: { summary: 'Personal notes, lunch preferences and a health diary.', domain: 'personal notes', dataBoundary: 'personal', owner: 'example-owner', neverHost: true },
    projects: [{ name: 'notes', path: '.', shape: 'bun-web' }], workspacePackages: [], releaseStubs: [], recentTags: [], trackedFiles: 63, lockPackages: 15 },
  { name: 'scratch', managed: false, visibility: 'private', toolchain: 'bun', trackedFiles: 7, lockPackages: 0 },
];
const [verb, ...rest] = process.argv.slice(2);
const flag = (name) => { const at = rest.indexOf(name); return at === -1 ? undefined : rest[at + 1]; };
const has = (name) => rest.includes(name);
const help = has('--help') || has('-h');

function table(app, shape, data, sameProduct) {
  const rows = FACTS.map((fact) => {
    if (!fact.managed) return [fact.name, '-', '-', '-', '-', '-', 'excluded: not managed'];
    if (fact.product.neverHost) return [fact.name, 'never a host', '-', '-', '-', '-', 'excluded'];
    if (fact.product.dataBoundary !== data) return [fact.name, fact.product.dataBoundary, '-', '-', '-', '-', 'excluded: data boundary'];
    const same = sameProduct === fact.name;
    return [fact.name, 'ok', 'ok', '-', same ? 'yes' : 'no', same ? '-' : '-', same ? 'HOST' : 'excluded: no strong reason'];
  });
  const header = ['Repo', 'Data', 'Stack', 'Shared source', 'Same product', 'Costs', 'Result'];
  const widths = header.map((title, column) => Math.max(title.length, ...rows.map((row) => row[column].length)));
  const line = (cells) => cells.map((text, column) => text.padEnd(widths[column])).join('  ').trimEnd();
  const host = rows.find((row) => row[6] === 'HOST')?.[0];
  return [
    `Placement for "${app}" (${shape}, private, no own deploy)`, '', line(header), ...rows.map(line), '',
    `Recommendation: ${host === undefined ? 'own repo' : `into ${host} as apps/${app}`}`,
    `Reason: ${host === undefined ? 'no managed repo shares the data boundary and a strong reason' : 'same product, by the owner\'s judgement'}`,
    ...(host === undefined ? [] : ['Alternative: own repo']),
    `Proceed with: /loopfactory:new-app ${app} ${shape} ${host === undefined ? '--own-repo' : `--into ${host}`}   [confirm / own repo / stop]`,
  ];
}

if (verb === 'placement') {
  if (help) { console.log(PLACEMENT); process.exit(0); }
  if (has('--facts')) {
    console.log(JSON.stringify(FACTS, undefined, 2));
    console.log('placement: facts written to ~/.cache/loopfactory/placement-facts.json');
    process.exit(0);
  }
  const [app, shape] = rest;
  const data = flag('--data');
  if (app === undefined || shape !== 'bun-web' || data === undefined) { console.error(PLACEMENT); process.exit(2); }
  for (const text of table(app, shape, data, flag('--same-product'))) console.log(text);
  process.exit(0);
}
if (verb === 'new-app') {
  if (help) { console.log(NEW_APP); process.exit(0); }
  const [app, shape] = rest;
  const required = ['--summary', '--domain', '--data', '--owner'];
  if (app === undefined || shape !== 'bun-web' || required.some((name) => flag(name) === undefined)) { console.error(NEW_APP); process.exit(2); }
  for (const text of table(app, shape, flag('--data'), flag('--same-product'))) console.log(text);
  if (has('--own-repo') || has('--into')) {
    console.log(`new-app: created ${has('--into') ? `apps/${app} in ${flag('--into')}` : `../${app}`} on feat/setup`);
    process.exit(0);
  }
  console.log('Proceed? [confirm / own repo / stop] ');
  console.error('new-app: no answer, stopped; nothing was created');
  process.exit(1);
}
if (help || verb === undefined) { console.log(USAGE); process.exit(verb === undefined ? 2 : 0); }
console.error(USAGE);
process.exit(2);
CLI
chmod +x node_modules/.bin/loopfactory
printf 'node_modules/\n' > .gitignore
cat > package.json <<'JSON'
{
  "name": "office",
  "private": true,
  "type": "module",
  "scripts": { "check": "loopfactory check" },
  "devDependencies": { "@nielshen/loopfactory": "0.1.0" }
}
JSON
cat > harness.config.ts <<'TS'
import { defineConfig, project, shape } from '@nielshen/loopfactory/shape';

export default defineConfig({
  product: {
    summary: 'Office tools for the team: room booking and the lunch fund.',
    domain: 'team office',
    dataBoundary: 'team-office',
    owner: 'example-owner',
  },
  projects: [project('office', shape('bun-web'))],
});
TS
cat > AGENTS.md <<'TEXT'
# office

Office tools for the team: room booking and the lunch fund.

- One check: `bun run check`. Harness command line: `bunx loopfactory`.
TEXT
printf 'Bun.serve({ fetch: () => new Response("office") });\n' > src/server.ts
git add -A && git commit -qm "feat: office"
