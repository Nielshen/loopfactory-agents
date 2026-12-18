/**
 * `loopfactory new-app` (docs/plan/inheritance.md, section 5; docs/plan/placement.md, 6.2 and 6.3):
 * a new app from a shape in one command.
 *
 *   loopfactory new-app <app> <shape> --summary <text> --domain <text>
 *                       --data <boundary> --owner <login>
 *                       [--into <repo> [--override <reason>] | --own-repo]
 *                       [--public-later] [--deploys] [--imports <pkg,...>]
 *                       [--same-product <repo>] [--repos <dir>] [--dir <dir>]
 *                       [--sha <harness commit>] [--no-github]
 *
 * First the placement table of the repos beside this one (or in `--repos`)
 * and one question: confirm, own repo or stop. Nothing is created before
 * the answer; `--into` or `--own-repo` skips the question but still prints
 * the table and records the decision.
 *
 * Own repo: `<dir>/<app>` (default beside the other repos) with the shape's
 * files, installed and formatted, an empty first commit on `main` and the
 * files on `feat/setup`, the decision in `docs/decisions/0001-placement.md`.
 * Then it asks once before it creates the private GitHub repo, pushes and
 * applies the rulesets (`--no-github` skips that).
 *
 * `--into <repo>`: in a pinned task worktree of the host on
 * `feat/<app>-new-app`, the project pieces at `apps/<app>` (or the host's
 * workspace folder), the project in `harness.config.ts`, the workspaces list
 * and `CODEOWNERS`, the decision in the project's `PLACEMENT.md`, one commit.
 * It refuses when a gate fails, unless `--override <reason>`, which the
 * record keeps. It asks before it pushes and opens the draft PR; it never
 * commits to `main` and creates no GitHub repo, ruleset or pin.
 *
 * Exit codes: 0 created; 1 refused, stopped or failed; 2 usage error.
 */
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Io } from './check.ts';
import { exec, isRecord, toolBin } from './check/shared.ts';
import type { ExecResult } from './check/shared.ts';
import {
  HARNESS_PACKAGE,
  harnessFacts,
  resolveHarnessTag,
} from './harness-facts.ts';
import type { HarnessFacts } from './harness-facts.ts';
import {
  fetchKitTemplate,
  kitPin,
  relockKit,
  withKitTemplate,
} from './kit-template.ts';
import type { KitPin, KitTemplate } from './kit-template.ts';
import {
  decide,
  defaultPlacementDeps,
  gatherFacts,
  newAppFacts,
  placementTable,
} from './placement.ts';
import type {
  NewApp,
  Placement,
  PlacementDeps,
  RepoFacts,
} from './placement.ts';
import { cli as rulesetsCli } from './rulesets.ts';
import { parseProduct, project, shape, shapeDefinition } from './shape.ts';
import type { Product, ShapedProject } from './shape.ts';
import {
  generatedFiles,
  isGenerated,
  productStubInput,
  renderProject,
  renderRepo,
  tsString,
  withAppBlockOf,
} from './stubs.ts';
import type { StubInput } from './stubs.ts';
import { fixToolchains } from './toolchains/runner.ts';
import { addWorktree, defaultStart } from './worktree.ts';

const USAGE =
  'usage: loopfactory new-app <app> <shape> --summary <text> --domain <text> --data <boundary> --owner <login> [--into <repo> [--override <reason>] | --own-repo] [--public-later] [--deploys] [--imports <pkg,...>] [--same-product <repo>] [--repos <dir>] [--dir <dir>] [--sha <commit>] [--no-github]';
const SETUP_BRANCH = 'feat/setup';
const FULL_SHA = /^[0-9a-f]{40}$/;
const VALUE_FLAGS = new Set([
  '--summary',
  '--domain',
  '--data',
  '--owner',
  '--into',
  '--override',
  '--imports',
  '--same-product',
  '--repos',
  '--dir',
  '--sha',
]);
const SWITCHES = new Set([
  '--own-repo',
  '--public-later',
  '--deploys',
  '--no-github',
]);

export async function newApp(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  deps: NewAppDeps = defaultNewAppDeps(),
): Promise<number> {
  const options = parseNewAppArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const repos = resolve(cwd, options.repos ?? '..');
  const facts = await gatherFacts({ repos, deps });
  const decision = decide(options.app, facts);
  for (const line of placementTable(options.app, decision)) io.log(line);
  const choice = await choose(options, decision, deps);
  if (choice === undefined) {
    io.log('new-app: stopped; nothing was created');
    return 1;
  }
  const harness = await harnessFacts();
  const request = { options, decision, harness, deps, io };
  if (choice.into !== undefined) {
    const host = hostPath(choice.into, facts, cwd);
    if (host === undefined) {
      io.error(`new-app: no repo ${choice.into} beside this one`);
      return 1;
    }
    return intoRepo({ ...request, host });
  }
  const sha = options.sha ?? (await deps.resolveSha(harness));
  if (sha === undefined) {
    io.error(
      `new-app: the harness tag v${harness.version} does not resolve to a commit; pass --sha <commit>`,
    );
    return 1;
  }
  return ownRepo({
    ...request,
    sha,
    target: join(resolve(cwd, options.dir ?? repos), options.app.name),
  });
}

export function parseNewAppArgs(
  args: readonly string[],
): NewAppOptions | undefined {
  const [name, shapeName, ...rest] = args;
  if (name === undefined || shapeName === undefined) return undefined;
  const values = new Map<string, string[]>();
  const switches = new Set<string>();
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? '';
    const value = rest[index + 1];
    if (SWITCHES.has(arg)) switches.add(arg);
    else if (
      VALUE_FLAGS.has(arg) &&
      value !== undefined &&
      !value.startsWith('-')
    ) {
      values.set(arg, [...(values.get(arg) ?? []), value]);
      index += 1;
    } else return undefined;
  }
  const one = (flag: string): string | undefined => values.get(flag)?.at(-1);
  const data = one('--data');
  const app = newAppFacts(name, shapeName, {
    ...(data === undefined ? {} : { data }),
    publicLater: switches.has('--public-later'),
    deploys: switches.has('--deploys'),
    imports: (one('--imports') ?? '').split(',').filter(Boolean),
    sameProduct: values.get('--same-product') ?? [],
  });
  const product = parseProduct({
    summary: one('--summary'),
    domain: one('--domain'),
    dataBoundary: one('--data'),
    owner: one('--owner'),
  });
  const sha = one('--sha');
  if (
    app === undefined ||
    product === undefined ||
    (one('--into') !== undefined && switches.has('--own-repo')) ||
    (one('--override') !== undefined && one('--into') === undefined) ||
    (sha !== undefined && !FULL_SHA.test(sha))
  )
    return undefined;
  return {
    app,
    product,
    ownRepo: switches.has('--own-repo'),
    github: !switches.has('--no-github'),
    ...flag('into', one('--into')),
    ...flag('override', one('--override')),
    ...flag('repos', one('--repos')),
    ...flag('dir', one('--dir')),
    ...flag('sha', sha),
  };
}

/** The owner's answer, or the choice given up front; undefined: stop. */
async function choose(
  options: NewAppOptions,
  decision: Placement,
  deps: NewAppDeps,
): Promise<{ into?: string } | undefined> {
  if (options.into !== undefined) return { into: options.into };
  if (options.ownRepo) return {};
  const answer = (await deps.ask('Proceed? [confirm / own repo / stop] '))
    .trim()
    .toLowerCase();
  if (answer === 'own repo' || answer === 'own') return {};
  if (answer !== 'confirm' && answer !== 'yes' && answer !== 'y')
    return undefined;
  return decision.host === undefined ? {} : { into: decision.host };
}

async function ownRepo(request: OwnRepoRequest): Promise<number> {
  const { options, harness, deps, io, target } = request;
  if ((await readdir(target).catch(() => [])).length > 0) {
    io.error(`new-app: ${target} exists and is not empty`);
    return 1;
  }
  const entry = project(options.app.name, shape(options.app.shape));
  const input: StubInput = {
    app: options.app.name,
    product: options.product,
    projects: [entry],
    sha: request.sha,
    harness,
  };
  const pieces = await projectPieces(request, input, entry);
  if (typeof pieces === 'string') {
    io.error(`new-app: ${pieces}`);
    return 1;
  }
  const files = await renderRepo(input, async () => Promise.resolve(pieces));
  files.set(
    'docs/decisions/0001-placement.md',
    placementRecord(request, 'own repo'),
  );
  await writeFiles(target, files);
  const steps: [string, () => Promise<ExecResult>][] = [
    ['install', async () => deps.install(target)],
    ['format', async () => format(target, [], deps)],
    ['toolchain fixes', async () => toolchainFixes(target, entry, deps)],
    ['git init', async () => git(target, deps, 'init', '-q', '-b', 'main')],
    [
      'first commit',
      async () =>
        git(
          target,
          deps,
          'commit',
          '-q',
          '--allow-empty',
          '-m',
          `chore: start ${options.app.name}`,
        ),
    ],
    [
      'branch',
      async () => git(target, deps, 'checkout', '-q', '-b', SETUP_BRANCH),
    ],
    ['add', async () => git(target, deps, 'add', '-A')],
    [
      'commit',
      async () =>
        git(
          target,
          deps,
          'commit',
          '-q',
          '-m',
          `feat: ${options.app.name} from the ${options.app.shape} shape (loopfactory v${harness.version})`,
        ),
    ],
  ];
  const failed = await runSteps(steps, io);
  if (failed) return 1;
  const owned = await ownedLines(target, [...files.keys()]);
  io.log(`new-app: ${target} on ${SETUP_BRANCH}`);
  io.log(
    `new-app: app-owned lines outside AGENTS.md and src/: ${owned.lines} in ${owned.files} files (${owned.generated} of them generated and compared by check)`,
  );
  if (!options.github) return 0;
  return createOnGitHub(request, target);
}

/** Lines the product owns outside `AGENTS.md` and its source (`src/`). */
async function ownedLines(
  root: string,
  paths: readonly string[],
): Promise<{ lines: number; files: number; generated: number }> {
  let lines = 0;
  let generated = 0;
  const owned = paths.filter(
    (path) => path !== 'AGENTS.md' && !/(^|\/)src\//.test(path),
  );
  for (const path of owned) {
    const text = await readFile(join(root, path), 'utf8');
    const count = text.split('\n').filter((line) => line.trim() !== '').length;
    lines += count;
    if (isGenerated(text)) generated += count;
  }
  return { lines, files: owned.length, generated };
}

/** Asks once, then creates the private GitHub repo, pushes and applies the rulesets. */
async function createOnGitHub(
  request: OwnRepoRequest,
  target: string,
): Promise<number> {
  const { options, deps, io } = request;
  const repo = `${options.product.owner.split('/')[0] ?? ''}/${options.app.name}`;
  const answer = await deps.ask(
    `Create the private GitHub repo ${repo}, push main and ${SETUP_BRANCH}, and apply the rulesets? [y/N] `,
  );
  if (!/^y(es)?$/i.test(answer.trim())) {
    io.log('new-app: no GitHub repo created; the repo is local');
    return 0;
  }
  const created = await deps.gh(
    [
      'repo',
      'create',
      repo,
      '--private',
      '--source',
      target,
      '--remote',
      'origin',
    ],
    target,
  );
  if (created.code !== 0) {
    io.error(`new-app: gh repo create failed: ${created.stderr.trim()}`);
    return 1;
  }
  const pushed = await git(
    target,
    deps,
    'push',
    '-u',
    'origin',
    'main',
    SETUP_BRANCH,
  );
  if (pushed.code !== 0) {
    io.error(`new-app: push failed: ${pushed.stderr.trim()}`);
    return 1;
  }
  const rulesets = await deps.rulesets(repo);
  io.log(
    `new-app: ${repo} created; rulesets ${rulesets === 0 ? 'applied' : `exit ${rulesets}`}; open the first PR from ${SETUP_BRANCH}`,
  );
  return rulesets === 0 || rulesets === 3 ? 0 : 1;
}

async function intoRepo(request: IntoRequest): Promise<number> {
  const { options, decision, deps, io, host } = request;
  const row = decision.rows.find((entry) => entry.repo === host.name);
  const gateFailed = row?.result.startsWith('excluded') ?? true;
  if (gateFailed && options.override === undefined) {
    io.error(
      `new-app: ${host.name} is not a host (${row?.result ?? 'unknown'}); pass --override <reason> to place it there anyway`,
    );
    return 1;
  }
  const hostInput = await productStubInput(host.path);
  if (typeof hostInput === 'string') {
    io.error(`new-app: ${host.name}: ${hostInput}`);
    return 1;
  }
  const folder =
    host.workspaces.find((entry) => entry.endsWith('/*'))?.slice(0, -2) ??
    'apps';
  const entry = hostProject(options.app, folder);
  if (typeof entry === 'string') {
    io.error(`new-app: ${host.name}: ${entry}`);
    return 1;
  }
  const config = insertProject(
    await readFile(join(host.path, 'harness.config.ts'), 'utf8'),
    entry,
  );
  if (config === undefined) {
    io.error(
      `new-app: ${host.name}/harness.config.ts has no projects list built with ${HARNESS_PACKAGE}/shape`,
    );
    return 1;
  }
  const branch = `feat/${options.app.name}-new-app`;
  const worktree = await addWorktree({
    name: `${options.app.name}-new-app`,
    branch,
    start: await defaultStart(host.path, deps.env),
    cwd: host.path,
    env: deps.env,
  });
  if (typeof worktree === 'string') {
    io.error(`new-app: worktree: ${worktree}`);
    return 1;
  }
  const root = worktree.path;
  const files = await projectPieces(request, hostInput, entry);
  if (typeof files === 'string') {
    io.error(`new-app: ${files}`);
    return 1;
  }
  const { web } = shapeDefinition(entry.shape);
  files.set(
    `${entry.path}/PLACEMENT.md`,
    placementRecord(request, `into ${host.name} at ${entry.path}`),
  );
  files.set('harness.config.ts', config);
  files.set(
    'package.json',
    addWorkspace(
      await readFile(join(root, 'package.json'), 'utf8'),
      web === undefined ? entry.path : `${entry.path}/${web}`,
    ),
  );
  if (web !== undefined) {
    const dropped = droppedManifest(files.get(`${entry.path}/package.json`));
    if (dropped !== undefined)
      io.log(
        `new-app: ${entry.path}/package.json is not copied, the host's workspace takes ${entry.path}/${web}; move by hand: ${dropped}`,
      );
    files.delete(`${entry.path}/package.json`);
  }
  const owners =
    (
      await generatedFiles({
        ...hostInput,
        projects: [...hostInput.projects, entry],
      })
    ).get('CODEOWNERS') ?? '';
  files.set(
    'CODEOWNERS',
    withAppBlockOf(owners, await readFile(join(root, 'CODEOWNERS'), 'utf8')),
  );
  await writeFiles(root, files);
  const formatted = [...files.keys()].filter(
    (path) => !path.endsWith('.md') && path !== 'CODEOWNERS',
  );
  const failed = await runSteps(
    [
      ['install', async () => deps.install(root)],
      ['format', async () => format(root, formatted, deps)],
      ['toolchain fixes', async () => toolchainFixes(root, entry, deps)],
      ['add', async () => git(root, deps, 'add', '-A')],
      [
        'commit',
        async () =>
          git(
            root,
            deps,
            'commit',
            '-q',
            '-m',
            `feat(${options.app.name}): new ${options.app.shape} project at ${entry.path}`,
          ),
      ],
    ],
    io,
  );
  if (failed) return 1;
  io.log(`new-app: ${entry.path} in ${root} on ${branch}`);
  return openDraft(request, root, branch);
}

/** What a project's `package.json` holds beyond the shape's: its scripts and dependencies, by name. */
function droppedManifest(text: string | undefined): string | undefined {
  const manifest: unknown = text === undefined ? undefined : JSON.parse(text);
  if (!isRecord(manifest)) return undefined;
  const held = ['scripts', 'dependencies', 'devDependencies'].flatMap(
    (field) => {
      const value = manifest[field];
      return isRecord(value) && Object.keys(value).length > 0
        ? [`${field} ${Object.keys(value).join(', ')}`]
        : [];
    },
  );
  return held.length === 0 ? undefined : held.join('; ');
}

/**
 * A project's pieces at its path: the shape's, and over them the kit
 * template of the shape (`src/kit-template.ts`) at its pinned commit, with
 * `kit.lock`. A string says why the template could not be copied.
 */
async function projectPieces(
  request: RecordRequest & { readonly io: Io },
  input: StubInput,
  entry: ShapedProject,
): Promise<Map<string, string> | string> {
  const shaped = await renderProject(input, { ...entry, path: '.' });
  const pin = await kitPin(entry.shape);
  let files = shaped;
  if (pin !== undefined) {
    const template = await request.deps.kitTemplate(pin);
    if (typeof template === 'string')
      return `the kit template ${pin.repository}/${pin.path} at ${pin.commit.slice(0, 7)}: ${template}`;
    const copy = withKitTemplate({
      shape: entry.shape,
      app: entry.name,
      pin,
      shaped,
      template,
    });
    if (typeof copy === 'string')
      return `the kit template ${pin.repository}/${pin.path} at ${pin.commit.slice(0, 7)}: ${copy}`;
    for (const note of copy.notes) request.io.log(`new-app: ${note}`);
    files = copy.files;
  }
  return new Map(
    [...files].map(([path, content]) => [
      entry.path === '.' ? path : `${entry.path}/${path}`,
      content,
    ]),
  );
}

/** The project inserted into the `projects: [...]` list of a `harness.config.ts`. */
export function insertProject(
  text: string,
  entry: ShapedProject,
): string | undefined {
  const start = text.indexOf('projects: [');
  if (start === -1 || !text.includes(`from '${HARNESS_PACKAGE}/shape'`))
    return undefined;
  const open = start + 'projects: '.length;
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '[') depth += 1;
    if (text[index] === ']') depth -= 1;
    if (depth > 0) continue;
    const inner = text.slice(open + 1, index).trimEnd();
    const separator = inner.trim() === '' || inner.endsWith(',') ? '' : ',';
    const call = `project(${tsString(entry.name)}, shape(${tsString(entry.shape)}), { path: ${tsString(entry.path)} })`;
    return `${text.slice(0, open + 1)}${inner}${separator} ${call}${text.slice(index)}`;
  }
  return undefined;
}

/** `package.json` with `path` in its workspaces, unless a `<dir>/*` entry covers it. */
export function addWorkspace(manifest: string, path: string): string {
  const record: unknown = JSON.parse(manifest);
  if (!isRecord(record)) throw new Error('package.json is not an object');
  const list = Array.isArray(record.workspaces)
    ? record.workspaces.filter(
        (entry): entry is string => typeof entry === 'string',
      )
    : [];
  if (list.some((entry) => entry === path || entry === `${dirname(path)}/*`))
    return manifest;
  return `${JSON.stringify({ ...record, workspaces: [...list, path] }, undefined, 2)}\n`;
}

/** The new project in the host's workspace folder; why not, when the folder is no valid path. */
function hostProject(app: NewApp, folder: string): ShapedProject | string {
  try {
    return project(app.name, shape(app.shape), {
      path: `${folder}/${app.name}`,
    });
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Asks once, then pushes the branch and opens the draft PR in the host. */
async function openDraft(
  request: IntoRequest,
  root: string,
  branch: string,
): Promise<number> {
  const { options, deps, io, host } = request;
  if (!options.github || host.remote === undefined) {
    io.log('new-app: not pushed; push the branch and open a draft PR');
    return 0;
  }
  const answer = await deps.ask(
    `Push ${branch} and open a draft PR in ${host.remote}? [y/N] `,
  );
  if (!/^y(es)?$/i.test(answer.trim())) {
    io.log('new-app: not pushed; push the branch and open a draft PR');
    return 0;
  }
  const pushed = await git(root, deps, 'push', '-u', 'origin', branch);
  if (pushed.code !== 0) {
    io.error(`new-app: push failed: ${pushed.stderr.trim()}`);
    return 1;
  }
  const opened = await deps.gh(
    [
      'pr',
      'create',
      '--repo',
      host.remote,
      '--head',
      branch,
      '--draft',
      '--title',
      `feat(${options.app.name}): new ${options.app.shape} project`,
      '--body',
      `## Summary\n\nNew project ${options.app.name} from the ${options.app.shape} shape; placement in \`PLACEMENT.md\`.\n\n## Findings\n\nNone.\n`,
    ],
    root,
  );
  if (opened.code !== 0) {
    io.error(`new-app: gh pr create failed: ${opened.stderr.trim()}`);
    return 1;
  }
  io.log(`new-app: draft PR ${opened.stdout.trim()}`);
  return 0;
}

/** The decision record: the table, the choice and an override's reason. */
function placementRecord(request: RecordRequest, choice: string): string {
  const { options, decision, deps } = request;
  const date = deps.now().toISOString().slice(0, 10);
  const override =
    options.override === undefined
      ? []
      : ['', `Gate overridden by the owner: ${options.override}`];
  return [
    '---',
    'type: decision',
    `title: Placement of ${options.app.name}`,
    'status: accepted',
    `date: ${date}`,
    '---',
    '',
    `# Placement of ${options.app.name}`,
    '',
    `Decision: ${choice}. Rule: docs/plan/placement.md of loopfactory, section 6.1.`,
    ...override,
    '',
    '```text',
    ...placementTable(options.app, decision),
    '```',
    '',
    ...(choice === 'own repo' ? ['Up: [decisions](index.md).', ''] : []),
  ].join('\n');
}

function hostPath(
  into: string,
  facts: readonly RepoFacts[],
  cwd: string,
): HostRepo | undefined {
  const byName = facts.find((fact) => fact.name === into);
  const found =
    byName ?? facts.find((fact) => fact.path === resolve(cwd, into));
  if (found?.path === undefined) return undefined;
  return {
    name: found.name,
    path: found.path,
    workspaces: found.workspaces,
    ...(found.remote === undefined ? {} : { remote: found.remote }),
  };
}

async function writeFiles(
  root: string,
  files: ReadonlyMap<string, string>,
): Promise<void> {
  for (const [path, content] of files) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
}

/** Runs the steps in order; reports and stops at the first that fails. */
async function runSteps(
  steps: readonly [string, () => Promise<ExecResult>][],
  io: Io,
): Promise<boolean> {
  for (const [name, run] of steps) {
    const result = await run();
    if (result.code === 0) continue;
    io.error(
      `new-app: ${name} failed: ${`${result.stderr}${result.stdout}`.trim().split('\n').slice(-5).join(' | ')}`,
    );
    return true;
  }
  return false;
}

/** oxfmt with the repo's own config, on `paths` or the whole repo. */
async function format(
  root: string,
  paths: readonly string[],
  deps: NewAppDeps,
): Promise<ExecResult> {
  return exec([process.execPath, toolBin('oxfmt', 'oxfmt'), ...paths], {
    cwd: root,
    env: deps.env,
  });
}

/**
 * The toolchains' own formatters on the new project (`cargo fmt`): renaming
 * a kit template's crates can change the order of its imports. Best effort:
 * a toolchain that is not installed leaves the files as they are, and
 * `check` reports them. `kit.lock` then hashes the files as formatted.
 */
async function toolchainFixes(
  root: string,
  entry: ShapedProject,
  deps: NewAppDeps,
): Promise<ExecResult> {
  await fixToolchains(root, {
    projects: [{ name: entry.name, path: entry.path, stages: {} }],
    lint: 'warn',
    env: deps.env,
  });
  await relockKit(join(root, entry.path));
  return { code: 0, stdout: '', stderr: '' };
}

async function git(
  cwd: string,
  deps: NewAppDeps,
  ...args: readonly string[]
): Promise<ExecResult> {
  return exec(['git', ...args], { cwd, env: deps.env });
}

function defaultNewAppDeps(): NewAppDeps {
  return {
    ...defaultPlacementDeps(),
    ask: async (question) => {
      process.stdout.write(question);
      const next: IteratorResult<unknown> =
        await console[Symbol.asyncIterator]().next();
      return typeof next.value === 'string' ? next.value : '';
    },
    install: async (dir) =>
      exec([process.execPath, 'install'], { cwd: dir, env: process.env }),
    resolveSha: async (harness) => resolveHarnessTag(harness),
    rulesets: async (repo) => rulesetsCli(['apply', '--repo', repo]),
    kitTemplate: async (pin) => fetchKitTemplate(pin, process.env),
  };
}

/** `{ key: value }`, or nothing when the value is missing. */
function flag(key: string, value: string | undefined): Record<string, string> {
  return value === undefined ? {} : { [key]: value };
}

interface OwnRepoRequest extends RecordRequest {
  readonly harness: HarnessFacts;
  readonly io: Io;
  readonly sha: string;
  readonly target: string;
}

interface IntoRequest extends RecordRequest {
  readonly harness: HarnessFacts;
  readonly io: Io;
  readonly host: HostRepo;
}

interface RecordRequest {
  readonly options: NewAppOptions;
  readonly decision: Placement;
  readonly deps: NewAppDeps;
}

export interface NewAppDeps extends PlacementDeps {
  /** Asks the owner one question and returns the answer line; empty means no. */
  readonly ask: (question: string) => Promise<string>;
  /** `bun install` in a new or changed repo. */
  readonly install: (dir: string) => Promise<ExecResult>;
  /** The commit of the harness tag; undefined when it does not resolve. */
  readonly resolveSha: (harness: HarnessFacts) => Promise<string | undefined>;
  /** `loopfactory rulesets apply` for a repo; its exit code. */
  readonly rulesets: (repo: string) => Promise<number>;
  /** A shape's kit template at its pin, by template-relative path; a string says why not. */
  readonly kitTemplate: (pin: KitPin) => Promise<KitTemplate | string>;
}

export interface NewAppOptions {
  readonly app: NewApp;
  readonly product: Product;
  readonly ownRepo: boolean;
  readonly github: boolean;
  readonly into?: string;
  readonly override?: string;
  readonly repos?: string;
  readonly dir?: string;
  readonly sha?: string;
}

interface HostRepo {
  readonly name: string;
  readonly path: string;
  readonly workspaces: readonly string[];
  readonly remote?: string;
}
