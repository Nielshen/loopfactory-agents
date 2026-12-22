/**
 * Placement (docs/plan/placement.md, section 6): where a new app lives.
 *
 *   loopfactory placement --facts [--repos <dir>] [--owner <login>] [--out <file>]
 *   loopfactory placement <app> <shape> --data <boundary> [--public-later]
 *                         [--deploys] [--imports <pkg,...>] [--same-product <repo>]
 *                         [--repos <dir>] [--owner <login>]
 *
 * `--facts` gathers, read-only and without a model, the facts of every
 * repo beside the current one (the parent directory, or `--repos`) and of
 * the owner's GitHub repos that are not cloned: managed or not, visibility,
 * product block, projects, workspace packages, toolchains, release stubs and
 * recent tags, and size per worktree. The owner's repos may be private, so
 * the facts are printed and written to a file outside any repo (default
 * `~/.cache/loopfactory/placement-facts.json`).
 *
 * With an app, the rule runs as code and prints one table and the
 * recommendation. Per candidate host, stopping at the first failure:
 * not managed or `neverHost`; data boundary differs; stack (the host
 * lacks one of the shape's toolchains: a wasm app needs Cargo and Bun);
 * then a strong reason: the app imports the host's unpublished workspace
 * packages (shared source, computed), or the owner's judgement
 * that it is the same product (`--same-product`, made by the skill from the
 * two summaries). Visibility, release rhythm and worktree size are costs,
 * printed and never a gate.
 *
 * Exit codes: 0 printed; 1 the facts file could not be written; 2 usage error.
 */
import { mkdir, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { Io } from './check.ts';
import { exec, isRecord } from './check/shared.ts';
import { staticConfig } from './placement/static-config.ts';
import { isShapeName, parseProduct, shapeDefinition } from './shape.ts';
import type { Product, ShapeName } from './shape.ts';

const USAGE =
  'usage: loopfactory placement --facts [--repos <dir>] [--owner <login>] [--out <file>] | <app> <shape> --data <boundary> [--public-later] [--deploys] [--imports <pkg,...>] [--same-product <repo>] [--repos <dir>] [--owner <login>]';
const RECENT_DAYS = 90;
const PUBLIC = 'public';
const DAY_MS = 86_400_000;
const NAME = /^[a-z][a-z0-9-]*$/;
const REMOTE = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/;
const LOCK_ENTRY = /^ {4}"[^"]+": \[/gm;

export async function placement(
  args: readonly string[],
  io: Io,
  cwd = process.cwd(),
  deps: PlacementDeps = defaultPlacementDeps(),
): Promise<number> {
  const options = parsePlacementArgs(args);
  if (options === undefined) {
    io.error(USAGE);
    return 2;
  }
  const facts = await gatherFacts({
    repos: options.repos ?? dirname(resolve(cwd)),
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    deps,
  });
  if (options.app === undefined) {
    const out = options.out ?? defaultFactsFile(deps.env);
    const refused = await writeFacts(out, facts, deps.env);
    for (const line of JSON.stringify(facts, undefined, 2).split('\n'))
      io.log(line);
    if (refused !== undefined) {
      io.error(`placement: ${refused}`);
      return 1;
    }
    io.log(`placement: facts written to ${out}`);
    return 0;
  }
  for (const line of placementTable(options.app, decide(options.app, facts)))
    io.log(line);
  return 0;
}

export function parsePlacementArgs(
  args: readonly string[],
): PlacementOptions | undefined {
  const [first, second, ...rest] = args;
  if (first === '--facts') {
    const flags = parseFlags([second, ...rest].filter(isDefined));
    if (flags === undefined || flags.app !== undefined) return undefined;
    return flags.options;
  }
  if (first === undefined || second === undefined) return undefined;
  const flags = parseFlags(rest);
  if (flags?.app === undefined || flags.options.out !== undefined)
    return undefined;
  const app = newAppFacts(first, second, flags.app);
  return app === undefined ? undefined : { ...flags.options, app };
}

/**
 * The facts of the new app from its name, shape and flags; undefined when
 * the name or shape is not valid or the data boundary is missing.
 */
export function newAppFacts(
  name: string,
  shape: string,
  flags: AppFlags,
): NewApp | undefined {
  if (!NAME.test(name) || !isShapeName(shape) || flags.data === undefined)
    return undefined;
  return {
    name,
    shape,
    dataBoundary: flags.data,
    publicLater: flags.publicLater,
    deploysAlone: flags.deploys,
    imports: flags.imports,
    sameProduct: flags.sameProduct,
  };
}

/** Facts of the local repos in `repos` and of the owner's repos on GitHub that are not cloned. */
export async function gatherFacts(request: FactsRequest): Promise<RepoFacts[]> {
  const { deps } = request;
  const local = await localRepos(request.repos);
  const facts = await Promise.all(
    local.map(async (path) => repoFacts(path, deps)),
  );
  if (request.owner !== undefined) {
    const known = new Set(facts.map((fact) => fact.remote ?? ''));
    for (const remote of await ownerRepos(request.owner, deps))
      if (!known.has(remote.name))
        facts.push({
          ...emptyFacts(remote.name.split('/')[1] ?? remote.name),
          remote: remote.name,
          visibility: remote.visibility,
          note: 'not cloned: clone it beside the others to evaluate it',
        });
  }
  return facts.toSorted((a, b) => a.name.localeCompare(b.name));
}

/** The placement rule as code (docs/plan/placement.md, section 6.2). */
export function decide(app: NewApp, facts: readonly RepoFacts[]): Placement {
  const rows = facts.map((fact) => judge(app, fact));
  const hosts = rows.filter((row) => row.result === 'HOST');
  const importing = hosts.filter((row) => row.sharedSource.length > 0);
  const ranked = importing.toSorted(
    (a, b) => b.sharedSource.length - a.sharedSource.length,
  );
  const [first, second] = ranked;
  const chosen =
    hosts.length === 1
      ? hosts[0]
      : second !== undefined &&
          second.sharedSource.length === first?.sharedSource.length
        ? undefined
        : first;
  return {
    rows,
    ...(chosen === undefined ? {} : { host: chosen.repo }),
    reason: chosen === undefined ? ownRepoReason(hosts) : hostReason(chosen),
    alternative:
      chosen === undefined
        ? undefined
        : `own repo${chosen.sharedSource.length > 0 ? `; cost: ${chosen.sharedSource.join(', ')} must become a pinned package first` : ''}`,
    wanted: wantedCode(app, facts, chosen?.repo),
  };
}

/** The table, the recommendation and the question of section 6.2. */
export function placementTable(app: NewApp, result: Placement): string[] {
  const header = [
    'Repo',
    'Data',
    'Stack',
    'Shared source',
    'Same product',
    'Costs',
    'Result',
  ];
  const cells = result.rows.map((row) => [
    row.repo,
    row.data,
    row.stack,
    row.sharedSource.length === 0 ? '-' : row.sharedSource.join(', '),
    row.sameProduct,
    row.costs.length === 0 ? '-' : row.costs.join('; '),
    row.result,
  ]);
  const widths = header.map((title, column) =>
    Math.max(title.length, ...cells.map((cell) => (cell[column] ?? '').length)),
  );
  const line = (cell: readonly string[]): string =>
    cell
      .map((text, column) => text.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd();
  const visibility = app.publicLater ? 'public later' : 'private';
  const release = app.deploysAlone ? 'deploys on its own' : 'no own deploy';
  return [
    `Placement for "${app.name}" (${app.shape}, ${visibility}, ${release})`,
    '',
    line(header),
    ...cells.map(line),
    '',
    `Recommendation: ${result.host === undefined ? 'own repo' : `into ${result.host} as apps/${app.name}`}`,
    `Reason: ${result.reason}`,
    ...(result.alternative === undefined
      ? []
      : [`Alternative: ${result.alternative}`]),
    ...result.wanted.map((entry) => `Wanted code: ${entry}`),
    `Proceed with: /loopfactory:new-app ${app.name} ${app.shape} ${result.host === undefined ? '--own-repo' : `--into ${result.host}`}   [confirm / own repo / stop]`,
  ];
}

function judge(app: NewApp, fact: RepoFacts): Row {
  const row = {
    repo: fact.name,
    data: '-',
    stack: '-',
    sharedSource: [] as string[],
    sameProduct: '-',
    costs: [] as string[],
  };
  if (fact.note !== undefined)
    return { ...row, result: `excluded: ${fact.note}` };
  if (fact.product === undefined)
    return { ...row, result: 'excluded: not managed' };
  if (fact.product.neverHost === true)
    return { ...row, data: 'never a host', result: 'excluded' };
  if (app.publicLater && fact.product.dataBoundary !== PUBLIC)
    return {
      ...row,
      data: fact.product.dataBoundary,
      result: 'excluded: private data beside code that may go public',
    };
  if (fact.product.dataBoundary !== app.dataBoundary)
    return {
      ...row,
      data: fact.product.dataBoundary,
      result: 'excluded: data boundary',
    };
  const lacking = shapeDefinition(app.shape).toolchains.filter(
    (toolchain) =>
      !fact.toolchains.includes(toolchain) &&
      !(toolchain === 'rust-native' && fact.toolchains.includes('cargo')),
  );
  if (lacking.length > 0)
    return {
      ...row,
      data: 'ok',
      stack: `${fact.toolchains.join('+') || 'none'}, lacks ${lacking.join('+')}`,
      result: 'excluded: stack',
    };
  const unpublished = new Set(
    fact.packages.filter((pkg) => pkg.private).map((pkg) => pkg.name),
  );
  const sharedSource = app.imports.filter((name) => unpublished.has(name));
  const same = app.sameProduct.includes(fact.name);
  return {
    ...row,
    data: 'ok',
    stack: 'ok',
    sharedSource,
    sameProduct: same ? 'yes (judgement)' : 'no',
    costs: costsOf(app, fact),
    result: sharedSource.length > 0 || same ? 'HOST' : 'no strong reason',
  };
}

function costsOf(app: NewApp, fact: RepoFacts): string[] {
  return [
    ...(app.publicLater && fact.visibility !== 'public'
      ? [`${fact.visibility} host: extract and scrub before going public`]
      : []),
    ...(app.deploysAlone ? [`own release stub, tags ${app.name}-v*`] : []),
    `worktree ${fact.trackedFiles} files, ${fact.lockPackages} packages`,
  ];
}

function hostReason(row: Row): string {
  const reasons = [
    ...(row.sharedSource.length > 0
      ? [
          `imports ${row.sharedSource.length} unpublished package${row.sharedSource.length === 1 ? '' : 's'} of ${row.repo}`,
        ]
      : []),
    ...(row.sameProduct.startsWith('yes')
      ? ['the same product (the owner’s judgement)']
      : []),
  ];
  return reasons.join(' and ');
}

function ownRepoReason(hosts: readonly Row[]): string {
  return hosts.length === 0
    ? 'no repo passes both gates with a strong reason'
    : `${hosts.map((row) => row.repo).join(' and ')} are equal hosts by the rule: the owner decides`;
}

/** Imported packages that live in a repo the app does not join, with their tier. */
function wantedCode(
  app: NewApp,
  facts: readonly RepoFacts[],
  host: string | undefined,
): string[] {
  const wanted: string[] = [];
  for (const name of app.imports)
    for (const fact of facts)
      if (fact.name !== host && fact.packages.some((pkg) => pkg.name === name))
        wanted.push(
          `${name} in ${fact.name}: move it to the harness if it is general practice, else extract a package repo`,
        );
  return wanted;
}

/** Git repos (a `.git` folder or file) directly under `dir`. */
async function localRepos(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const repos: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const inside: string[] = await readdir(join(dir, entry.name)).catch(
      () => [],
    );
    if (inside.includes('.git')) repos.push(join(dir, entry.name));
  }
  return repos;
}

/** The facts of one local repo. */
async function repoFacts(
  path: string,
  deps: PlacementDeps,
): Promise<RepoFacts> {
  const facts = emptyFacts(basename(path));
  const remote = await remoteName(path, deps.env);
  const visibility =
    remote === undefined ? 'local only' : await repoVisibility(remote, deps);
  const base = {
    ...facts,
    path,
    visibility,
    ...(remote === undefined ? {} : { remote }),
    ...(await sizeFacts(path, deps)),
    ...(await releaseFacts(path, deps)),
  };
  if (!(await Bun.file(join(path, 'harness.config.ts')).exists())) return base;
  const manifest = await readJson(join(path, 'package.json'));
  const packageManager = isRecord(manifest)
    ? manifest.packageManager
    : undefined;
  // Read, never imported: a repo beside this one may hold foreign code.
  const config = staticConfig(
    await Bun.file(join(path, 'harness.config.ts')).text(),
  );
  const product = parseProduct(config?.product);
  const projects = config?.projects;
  if (product === undefined)
    return {
      ...base,
      note: 'harness.config.ts has no product block of plain literals',
    };
  const listed = Array.isArray(projects)
    ? projects.filter(isRecord).flatMap((entry) =>
        typeof entry.name === 'string' && typeof entry.path === 'string'
          ? [
              {
                name: entry.name,
                path: entry.path,
                ...(typeof entry.shape === 'string'
                  ? { shape: entry.shape }
                  : {}),
              },
            ]
          : [],
      )
    : [];
  return {
    ...base,
    product,
    projects: listed,
    toolchains: await hostToolchains(path, packageManager, listed),
    workspaces: workspaceList(manifest),
    packages: await workspacePackages(path, workspaceList(manifest)),
  };
}

/**
 * The toolchains a host already installs: the package manager of
 * `packageManager`, Cargo when the root `Cargo.toml` holds a workspace, and
 * every toolchain of its projects' shapes (a repo that holds a wasm app has
 * Cargo).
 */
async function hostToolchains(
  path: string,
  packageManager: unknown,
  projects: readonly { readonly shape?: string }[],
): Promise<string[]> {
  const found = new Set<string>();
  if (typeof packageManager === 'string')
    found.add(packageManager.split('@')[0] ?? packageManager);
  if (await cargoWorkspace(path)) found.add('cargo');
  for (const { shape } of projects)
    if (shape !== undefined && isShapeName(shape))
      for (const toolchain of shapeDefinition(shape).toolchains)
        found.add(toolchain);
  return [...found];
}

/** Whether the repo's root `Cargo.toml` declares a workspace; read, never run. */
async function cargoWorkspace(path: string): Promise<boolean> {
  const file = Bun.file(join(path, 'Cargo.toml'));
  if (!(await file.exists())) return false;
  try {
    const manifest: unknown = Bun.TOML.parse(await file.text());
    return isRecord(manifest) && isRecord(manifest.workspace);
  } catch {
    return false;
  }
}

function emptyFacts(name: string): RepoFacts {
  return {
    name,
    visibility: 'unknown',
    projects: [],
    toolchains: [],
    workspaces: [],
    packages: [],
    releaseStubs: [],
    recentTags: 0,
    trackedFiles: 0,
    lockPackages: 0,
  };
}

async function remoteName(path: string, env: Env): Promise<string | undefined> {
  // The configured URL, before any insteadOf rewrite: it names the GitHub repo.
  const url = await exec(['git', 'config', '--get', 'remote.origin.url'], {
    cwd: path,
    env,
  });
  return url.code === 0 ? REMOTE.exec(url.stdout.trim())?.[1] : undefined;
}

async function repoVisibility(
  remote: string,
  deps: PlacementDeps,
): Promise<string> {
  const viewed = await deps.gh([
    'repo',
    'view',
    remote,
    '--json',
    'visibility',
  ]);
  const parsed = viewed.code === 0 ? parseJson(viewed.stdout) : undefined;
  const visibility = isRecord(parsed) ? parsed.visibility : undefined;
  return typeof visibility === 'string' ? visibility.toLowerCase() : 'unknown';
}

async function ownerRepos(
  owner: string,
  deps: PlacementDeps,
): Promise<{ name: string; visibility: string }[]> {
  const listed = await deps.gh([
    'repo',
    'list',
    owner,
    '--json',
    'nameWithOwner,visibility',
    '--limit',
    '200',
  ]);
  const parsed = listed.code === 0 ? parseJson(listed.stdout) : undefined;
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isRecord).flatMap((entry) =>
    typeof entry.nameWithOwner === 'string'
      ? [
          {
            name: entry.nameWithOwner,
            visibility:
              typeof entry.visibility === 'string'
                ? entry.visibility.toLowerCase()
                : 'unknown',
          },
        ]
      : [],
  );
}

async function sizeFacts(
  path: string,
  deps: PlacementDeps,
): Promise<{ trackedFiles: number; lockPackages: number }> {
  const listed = await exec(['git', 'ls-files', '-z'], {
    cwd: path,
    env: deps.env,
  });
  const lock = Bun.file(join(path, 'bun.lock'));
  const text = (await lock.exists()) ? await lock.text() : '';
  return {
    trackedFiles: listed.stdout.split('\0').filter((file) => file !== '')
      .length,
    lockPackages: text.match(LOCK_ENTRY)?.length ?? 0,
  };
}

async function releaseFacts(
  path: string,
  deps: PlacementDeps,
): Promise<{ releaseStubs: string[]; recentTags: number }> {
  const workflows = await readdir(join(path, '.github', 'workflows')).catch(
    () => [],
  );
  const tags = await exec(
    ['git', 'for-each-ref', 'refs/tags', '--format=%(creatordate:unix)'],
    { cwd: path, env: deps.env },
  );
  const since = deps.now().getTime() / 1000 - RECENT_DAYS * (DAY_MS / 1000);
  return {
    releaseStubs: workflows.filter((file) => file.startsWith('release')),
    recentTags: tags.stdout
      .split('\n')
      .filter((line) => line !== '' && Number(line) >= since).length,
  };
}

function workspaceList(manifest: unknown): string[] {
  const workspaces = isRecord(manifest) ? manifest.workspaces : undefined;
  const list = isRecord(workspaces) ? workspaces.packages : workspaces;
  return Array.isArray(list)
    ? list.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

/** Each workspace package's name, whether it is private, and whether it exports anything. */
async function workspacePackages(
  root: string,
  patterns: readonly string[],
): Promise<WorkspacePackage[]> {
  const dirs: string[] = [];
  for (const pattern of patterns)
    if (pattern.endsWith('/*')) {
      const parent = pattern.slice(0, -2);
      const entries = await readdir(join(root, parent), {
        withFileTypes: true,
      }).catch(() => []);
      for (const entry of entries)
        if (entry.isDirectory()) dirs.push(`${parent}/${entry.name}`);
    } else dirs.push(pattern);
  const packages: WorkspacePackage[] = [];
  for (const dir of dirs) {
    const manifest = await readJson(join(root, dir, 'package.json'));
    if (isRecord(manifest) && typeof manifest.name === 'string')
      packages.push({
        name: manifest.name,
        path: dir,
        private: manifest.private === true,
        exports: manifest.exports !== undefined || manifest.main !== undefined,
      });
  }
  return packages;
}

/** Writes the facts outside any repo; the reason when it refuses or fails. */
async function writeFacts(
  out: string,
  facts: readonly RepoFacts[],
  env: Env,
): Promise<string | undefined> {
  const inside = await exec(['git', 'rev-parse', '--show-toplevel'], {
    cwd: await nearestExisting(dirname(out)),
    env,
  });
  if (inside.code === 0)
    return `${out} is inside the repo ${inside.stdout.trim()}: the facts may be private, write them outside any repo`;
  await mkdir(dirname(out), { recursive: true });
  await Bun.write(out, `${JSON.stringify(facts, undefined, 2)}\n`);
  return undefined;
}

/** `dir` or its nearest ancestor that exists. */
async function nearestExisting(dir: string): Promise<string> {
  let current = dir;
  while (!(await exists(current)) && dirname(current) !== current)
    current = dirname(current);
  return current;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function defaultFactsFile(env: Env): string {
  const cache = env.XDG_CACHE_HOME ?? join(env.HOME ?? homedir(), '.cache');
  return join(cache, 'loopfactory', 'placement-facts.json');
}

function parseFlags(
  args: readonly string[],
): { options: PlacementOptions; app: AppFlags | undefined } | undefined {
  const options: { repos?: string; owner?: string; out?: string } = {};
  const app: {
    data?: string;
    publicLater: boolean;
    deploys: boolean;
    imports: string[];
    sameProduct: string[];
  } = { publicLater: false, deploys: false, imports: [], sameProduct: [] };
  let appFlag = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    const value = args[index + 1];
    const hasValue = value !== undefined && !value.startsWith('-');
    if (arg === '--public-later') [app.publicLater, appFlag] = [true, true];
    else if (arg === '--deploys') [app.deploys, appFlag] = [true, true];
    else if (!hasValue) return undefined;
    else {
      index += 1;
      if (arg === '--repos') options.repos = value;
      else if (arg === '--owner') options.owner = value;
      else if (arg === '--out') options.out = value;
      else if (arg === '--data') [app.data, appFlag] = [value, true];
      else if (arg === '--imports')
        [app.imports, appFlag] = [value.split(',').filter(Boolean), true];
      else if (arg === '--same-product')
        [app.sameProduct, appFlag] = [[...app.sameProduct, value], true];
      else return undefined;
    }
  }
  return { options, app: appFlag || app.data !== undefined ? app : undefined };
}

export function defaultPlacementDeps(): PlacementDeps {
  return {
    env: process.env,
    now: () => new Date(),
    gh: async (args, cwd = process.cwd()) => exec(['gh', ...args], { cwd }),
  };
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

async function readJson(path: string): Promise<unknown> {
  const file = Bun.file(path);
  return (await file.exists()) ? parseJson(await file.text()) : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

interface FactsRequest {
  readonly repos: string;
  readonly owner?: string;
  readonly deps: PlacementDeps;
}

export interface PlacementDeps {
  readonly env: Env;
  readonly now: () => Date;
  /** Runs `gh` with the arguments (placement makes read-only calls only). */
  readonly gh: (
    args: readonly string[],
    cwd?: string,
  ) => Promise<{ code: number; stdout: string; stderr: string }>;
}

type Env = Record<string, string | undefined>;

export interface PlacementOptions {
  readonly repos?: string;
  readonly owner?: string;
  readonly out?: string;
  readonly app?: NewApp;
}

export interface AppFlags {
  readonly data?: string;
  readonly publicLater: boolean;
  readonly deploys: boolean;
  readonly imports: readonly string[];
  readonly sameProduct: readonly string[];
}

/** What placement knows of the new app. */
export interface NewApp {
  readonly name: string;
  readonly shape: ShapeName;
  readonly dataBoundary: string;
  readonly publicLater: boolean;
  readonly deploysAlone: boolean;
  /** Package names the app expects to import. */
  readonly imports: readonly string[];
  /** Repos the owner judges to be the same product. */
  readonly sameProduct: readonly string[];
}

export interface RepoFacts {
  readonly name: string;
  readonly path?: string;
  /** `owner/name` on GitHub. */
  readonly remote?: string;
  readonly visibility: string;
  /** Why the repo is not evaluated: not cloned, or its config does not load. */
  readonly note?: string;
  readonly product?: Product;
  readonly projects: readonly {
    readonly name: string;
    readonly path: string;
    readonly shape?: string;
  }[];
  /**
   * The toolchains the host installs: the package manager of `packageManager`
   * (e.g. `bun`) and those of its projects' shapes (`cargo` for a wasm app).
   */
  readonly toolchains: readonly string[];
  readonly workspaces: readonly string[];
  readonly packages: readonly WorkspacePackage[];
  readonly releaseStubs: readonly string[];
  /** Tags created in the last 90 days. */
  readonly recentTags: number;
  readonly trackedFiles: number;
  readonly lockPackages: number;
}

interface WorkspacePackage {
  readonly name: string;
  readonly path: string;
  readonly private: boolean;
  readonly exports: boolean;
}

export interface Placement {
  readonly rows: readonly Row[];
  /** The recommended host; undefined: an own repo. */
  readonly host?: string;
  readonly reason: string;
  readonly alternative: string | undefined;
  /** Wanted code from repos the app does not join, with its tier. */
  readonly wanted: readonly string[];
}

interface Row {
  readonly repo: string;
  readonly data: string;
  readonly stack: string;
  readonly sharedSource: readonly string[];
  readonly sameProduct: string;
  readonly costs: readonly string[];
  readonly result: string;
}
