/**
 * The `curated-deps` rule: an app depends only on what the curated list
 * allows (the kit's `curated/README.md`). `curated` in `harness.config.ts`
 * names the list, a repo-relative directory holding `crates.toml` and
 * `npm.toml`, as a string or as `{ list, paths }`; `paths` are globs of the
 * manifests (`**\/Cargo.toml`, `**\/package.json`) the list holds, default
 * every manifest in the repo. A product that installs the kit as a package
 * names its copy under `node_modules` (`node_modules/loopfactory-kit/curated`):
 * a path needs no resolution and works offline. Without `curated` the rule
 * passes.
 *
 * Cargo: `cargo metadata --no-deps` in each workspace, so every member's
 * direct dependencies of every kind and target, `workspace = true` ones
 * resolved. For each dependency:
 *
 * - a path dependency inside the repo passes (workspace members, the
 *   crate's own dev-dependency on itself); one outside the repo and a git
 *   dependency are red;
 * - a `[[refused]]` crate is red, and so is a crate with no `[[crate]]` row;
 * - a row with `use = "dev"` allows only a dev-dependency;
 * - a row's `version` is a pin a decision fixed: the requirement must be
 *   that pin (`0.3.34` is Cargo's `^0.3.34`);
 * - features: a refused feature is red; the default features as a set
 *   (`default`) are allowed unless the row says `default-features = false`;
 *   an explicit feature must be in the row's `features`, or, for a row
 *   without them, among the crate's default features ("the crate's default
 *   features and no others", whether or not the set is switched off; read
 *   from `cargo metadata` with the crates already fetched, only when such a
 *   feature occurs).
 *
 * npm: every `package.json` in scope, its `dependencies`,
 * `peerDependencies` and `optionalDependencies` as shipped, its
 * `devDependencies` as dev. `workspace:` packages and path dependencies
 * inside the repo pass; git, URL and outside path dependencies are red. A
 * package must have a `[[package]]` row, and a row with `use = "dev"` is
 * allowed only in `devDependencies`. The kit's own packages (`@loopfactory/*`)
 * always pass, as `npm.toml` says, and so does the harness itself as a dev
 * dependency (the `pins` rule holds its form). Versions are the kit's pins,
 * not the list's: a range is not this rule's concern.
 */
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, posix, relative, resolve } from 'node:path';
import { HARNESS_PACKAGE } from '../harness-facts.ts';
import { exec, isRecord, passed, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'curated-deps';
const CRATES_FILE = 'crates.toml';
const NPM_FILE = 'npm.toml';
const SCHEMA = 1;
/** The kit's own packages, always allowed (`npm.toml`). */
const KIT_SCOPE = '@loopfactory/';
const CARGO_TIMEOUT_MS = 60_000;
const NPM_SHIPPED = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;
const NPM_DEV = 'devDependencies';
/** npm specifiers that fetch code from a git host or a URL. */
const REMOTE_SPEC =
  /^(?:git\+|git:|git@|github:|gitlab:|bitbucket:|gist:|https?:)/u;
/** `owner/repo` or `owner/repo#ref`, npm's GitHub shorthand. */
const GITHUB_SHORTHAND = /^[\w.-]+\/[\w.-]+(?:#.*)?$/u;
const PATH_SPEC = /^(?:file:|link:|\.{1,2}\/|\/|~\/)/u;

/** `curated` in `harness.config.ts`: a directory, or `{ list, paths }`. */
export function parseCuratedConfig(value: unknown): CuratedConfig | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === 'string' ? { list: value } : value;
  if (!isRecord(raw) || !isRepoDir(raw.list))
    throw new Error(
      'harness.config.ts: curated must be a repo-relative directory holding crates.toml and npm.toml, or { list, paths }',
    );
  const paths = raw.paths ?? [];
  if (
    !Array.isArray(paths) ||
    !paths.every((glob) => typeof glob === 'string' && glob.trim() !== '')
  )
    throw new Error(
      'harness.config.ts: curated.paths must be a list of manifest globs',
    );
  return { list: raw.list, paths: paths.map(String) };
}

function isRepoDir(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value !== '' &&
    !isAbsolute(value) &&
    value.split('/').every((segment) => segment !== '..' && segment !== '')
  );
}

export async function checkCuratedDeps(
  root: string,
  config: CuratedConfig | undefined,
  env: Record<string, string | undefined>,
): Promise<RuleResult> {
  if (config === undefined) return passed(RULE);
  const scope = config.paths.map((glob) => new Bun.Glob(glob));
  const inScope = (file: string): boolean =>
    scope.length === 0 || scope.some((glob) => glob.match(file));
  const manifests = (await repoFiles(root)).filter((file) => inScope(file));
  const cargoManifests = manifests.filter(
    (file) => posix.basename(file) === 'Cargo.toml',
  );
  const npmManifests = manifests.filter(
    (file) => posix.basename(file) === 'package.json',
  );
  const repo = await repoRoots(root);
  const findings: Finding[] = [];
  if (cargoManifests.length > 0) {
    const list = await readList(root, config.list, CRATES_FILE, parseCrateList);
    if (typeof list === 'string') findings.push({ message: list });
    else
      findings.push(
        ...(await cargoFindings(root, cargoManifests, list, repo, env)),
      );
  }
  if (npmManifests.length > 0) {
    const list = await readList(root, config.list, NPM_FILE, parseNpmList);
    if (typeof list === 'string') findings.push({ message: list });
    else
      for (const file of npmManifests) {
        const text = await Bun.file(join(root, file)).text();
        findings.push(...npmFindings(file, parseJson(text), list, repo));
      }
  }
  return { rule: RULE, findings: unique(findings), notices: [] };
}

/** The list file parsed, or why it cannot be read. */
async function readList<T>(
  root: string,
  dir: string,
  name: string,
  parse: (value: unknown) => T,
): Promise<T | string> {
  const path = posix.join(dir, name);
  const file = Bun.file(join(root, path));
  if (!(await file.exists()))
    return `${path} not found: \`curated\` in harness.config.ts names the curated list's directory`;
  try {
    return parse(Bun.TOML.parse(await file.text()));
  } catch (error) {
    return `${path}: ${error instanceof Error ? error.message : String(error)}`;
  }
}

// ---- the lists ----

export function parseCrateList(value: unknown): CrateList {
  const table = schemaTable(value);
  const crates = new Map<string, CrateRow>();
  for (const [index, row] of entries(table.crate, 'crate')) {
    const name = nameOf(row, `crate[${index}]`);
    crates.set(name, {
      name,
      features: optionalList(row.features, `${name}.features`),
      defaultFeatures: row['default-features'] !== false,
      version: typeof row.version === 'string' ? row.version : undefined,
      use: useOf(row.use, name, 'runtime'),
    });
  }
  const refused = entries(table.refused, 'refused').map(([index, row]) => {
    const name = nameOf(row, `refused[${index}]`);
    return {
      name,
      features: optionalList(row.features, `${name}.features`),
      instead: typeof row.instead === 'string' ? row.instead : 'another way',
    };
  });
  return { crates, refused };
}

export function parseNpmList(value: unknown): NpmList {
  const table = schemaTable(value);
  const packages = new Map<string, Use>();
  for (const [index, row] of entries(table.package, 'package')) {
    const name = nameOf(row, `package[${index}]`);
    packages.set(name, useOf(row.use, name, undefined));
  }
  return { packages };
}

function schemaTable(value: unknown): Record<string, unknown> {
  if (!isRecord(value) || value.schema !== SCHEMA)
    throw new Error(`schema must be ${SCHEMA}`);
  return value;
}

function entries(
  value: unknown,
  key: string,
): [number, Record<string, unknown>][] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((row) => isRecord(row)))
    throw new Error(`[[${key}]] must be a list of tables`);
  return value.map((row: Record<string, unknown>, index) => [index, row]);
}

function nameOf(row: Record<string, unknown>, where: string): string {
  if (typeof row.name !== 'string' || row.name === '')
    throw new Error(`${where} has no name`);
  return row.name;
}

function optionalList(
  value: unknown,
  where: string,
): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    throw new Error(`${where} must be a list of names`);
  return value.map(String);
}

function useOf(value: unknown, name: string, fallback: Use | undefined): Use {
  if (value === 'runtime' || value === 'dev') return value;
  if (value === undefined && fallback !== undefined) return fallback;
  throw new Error(`${name}.use must be "runtime" or "dev"`);
}

// ---- Cargo ----

/** The repo's root as given and as the file system resolves it. */
async function repoRoots(root: string): Promise<readonly string[]> {
  const real = await realpath(root).catch(() => root);
  return [...new Set([resolve(root), real])];
}

/**
 * The findings of every Cargo workspace the manifests belong to: metadata
 * runs once per workspace, from its shallowest manifest.
 */
async function cargoFindings(
  root: string,
  manifests: readonly string[],
  list: CrateList,
  repo: readonly string[],
  env: Record<string, string | undefined>,
): Promise<Finding[]> {
  const covered = new Set<string>();
  const findings: Finding[] = [];
  const byDepth = manifests.toSorted(
    (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
  );
  for (const manifest of byDepth) {
    if (covered.has(manifest)) continue;
    const dir = join(root, posix.dirname(manifest));
    const metadata = await cargoMetadata(dir, env, true);
    if (!metadata.ok) {
      covered.add(manifest);
      findings.push({ file: manifest, message: metadata.message });
      continue;
    }
    const packages = workspacePackages(metadata.value).map((pkg) => ({
      ...pkg,
      manifest: repoPath(repo, pkg.manifest),
    }));
    for (const pkg of packages) covered.add(pkg.manifest);
    covered.add(manifest);
    const held = packages.filter((pkg) => manifests.includes(pkg.manifest));
    const defaults = needsDefaults(held, list, repo)
      ? await crateDefaults(dir, env)
      : undefined;
    findings.push(...crateFindings(held, list, repo, defaults));
  }
  return findings;
}

/** A path relative to the repo, with `/`; the path itself when outside. */
function repoPath(roots: readonly string[], path: string): string {
  for (const root of roots) {
    const rel = relative(root, path);
    if (!rel.startsWith('..') && !isAbsolute(rel))
      return rel.split('\\').join('/');
  }
  return path;
}

/** The workspace members of `cargo metadata` output. */
export function workspacePackages(metadata: unknown): CargoPackage[] {
  if (!isRecord(metadata) || !Array.isArray(metadata.packages)) return [];
  const members = new Set(
    Array.isArray(metadata.workspace_members) ? metadata.workspace_members : [],
  );
  return metadata.packages.flatMap((pkg: unknown) => {
    if (
      !isRecord(pkg) ||
      !members.has(pkg.id) ||
      typeof pkg.name !== 'string' ||
      typeof pkg.manifest_path !== 'string'
    )
      return [];
    const dependencies = Array.isArray(pkg.dependencies)
      ? pkg.dependencies.flatMap((dep: unknown) => cargoDependency(dep))
      : [];
    return [{ name: pkg.name, manifest: pkg.manifest_path, dependencies }];
  });
}

function cargoDependency(dep: unknown): CargoDependency[] {
  if (!isRecord(dep) || typeof dep.name !== 'string') return [];
  return [
    {
      name: dep.name,
      source: typeof dep.source === 'string' ? dep.source : undefined,
      req: typeof dep.req === 'string' ? dep.req : '*',
      kind: typeof dep.kind === 'string' ? dep.kind : undefined,
      usesDefaultFeatures: dep.uses_default_features !== false,
      features: Array.isArray(dep.features)
        ? dep.features.filter((name) => typeof name === 'string')
        : [],
      path: typeof dep.path === 'string' ? dep.path : undefined,
    },
  ];
}

/**
 * Whether a dependency names a feature that only the crate's default set
 * can allow: its row has no `features`.
 */
function needsDefaults(
  packages: readonly CargoPackage[],
  list: CrateList,
  repo: readonly string[],
): boolean {
  return packages.some((pkg) =>
    pkg.dependencies.some((dep) => {
      const row = list.crates.get(dep.name);
      return (
        !local(dep, repo) &&
        row !== undefined &&
        row.features === undefined &&
        dep.features.some((feature) => feature !== 'default')
      );
    }),
  );
}

function local(dep: CargoDependency, repo: readonly string[]): boolean {
  return dep.path !== undefined && inside(repo, dep.path);
}

/**
 * Each fetched crate's default features, transitively within the crate, from
 * `cargo metadata` with dependencies; undefined when they are not fetched.
 */
async function crateDefaults(
  dir: string,
  env: Record<string, string | undefined>,
): Promise<ReadonlyMap<string, ReadonlySet<string>> | undefined> {
  const metadata = await cargoMetadata(dir, env, false);
  const value = metadata.ok ? metadata.value : undefined;
  if (!isRecord(value) || !Array.isArray(value.packages)) return undefined;
  const defaults = new Map<string, Set<string>>();
  for (const pkg of value.packages) {
    if (!isRecord(pkg) || typeof pkg.name !== 'string') continue;
    const set = defaults.get(pkg.name) ?? new Set<string>();
    for (const feature of defaultClosure(pkg.features)) set.add(feature);
    defaults.set(pkg.name, set);
  }
  return defaults;
}

async function cargoMetadata(
  dir: string,
  env: Record<string, string | undefined>,
  noDeps: boolean,
): Promise<{ ok: true; value: unknown } | { ok: false; message: string }> {
  const result = await exec(
    [
      'cargo',
      'metadata',
      '--format-version',
      '1',
      '--offline',
      ...(noDeps ? ['--no-deps'] : ['--locked']),
    ],
    { cwd: dir, env, timeoutMs: CARGO_TIMEOUT_MS },
  );
  if (result.code !== 0)
    return {
      ok: false,
      message: `cargo metadata failed: ${result.stderr.trim().split('\n').slice(-3).join(' ')}`,
    };
  return { ok: true, value: parseJson(result.stdout) };
}

/** The features `default` switches on, directly or through another feature. */
export function defaultClosure(features: unknown): Set<string> {
  const table = isRecord(features) ? features : {};
  const seen = new Set<string>();
  const queue = ['default'];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const enables = table[next];
    if (!Array.isArray(enables)) continue;
    for (const entry of enables) {
      if (typeof entry !== 'string' || entry.startsWith('dep:')) continue;
      const feature = entry.split('/')[0] ?? entry;
      if (feature.endsWith('?') || seen.has(feature)) continue;
      seen.add(feature);
      queue.push(feature);
    }
  }
  return seen;
}

/** The findings on the members' direct dependencies. */
export function crateFindings(
  packages: readonly CargoPackage[],
  list: CrateList,
  repo: readonly string[],
  defaults?: ReadonlyMap<string, ReadonlySet<string>>,
): Finding[] {
  return packages.flatMap((pkg) =>
    pkg.dependencies.flatMap((dep) =>
      dependencyFindings(dep, list, repo, defaults).map((message) => ({
        file: pkg.manifest,
        message,
      })),
    ),
  );
}

function dependencyFindings(
  dep: CargoDependency,
  list: CrateList,
  repo: readonly string[],
  defaults: ReadonlyMap<string, ReadonlySet<string>> | undefined,
): string[] {
  const { name } = dep;
  if (dep.path !== undefined)
    return inside(repo, dep.path)
      ? []
      : [
          `${name}: a path dependency outside the repo (${dep.path}) is outside code; only crates of the curated list, or code in this repo`,
        ];
  if (dep.source?.startsWith('git+') === true)
    return [
      `${name}: a git dependency (${dep.source.replace(/#.*$/u, '')}) is outside code; only registry crates of the curated list`,
    ];
  const whole = list.refused.find(
    (refusal) => refusal.name === name && refusal.features === undefined,
  );
  if (whole !== undefined)
    return [`${name} is refused by the curated list: use ${whole.instead}`];
  const row = list.crates.get(name);
  if (row === undefined) return [unlistedCrate(name, list)];
  const findings: string[] = [];
  if (row.use === 'dev' && dep.kind !== 'dev')
    findings.push(
      `${name} is curated for dev-dependencies only: move it to [dev-dependencies]`,
    );
  if (row.version !== undefined && dep.req !== cargoReq(row.version))
    findings.push(
      `${name}: requirement ${dep.req} is not the curated pin ${row.version}`,
    );
  const named = dep.usesDefaultFeatures
    ? ['default', ...dep.features]
    : dep.features;
  for (const feature of new Set(named))
    findings.push(...featureFindings(row, feature, list, defaults));
  return findings;
}

function unlistedCrate(name: string, list: CrateList): string {
  const partly = list.refused.find((refusal) => refusal.name === name);
  return `${name} is not on the curated list${partly === undefined ? '' : ` (use ${partly.instead})`}: write the part you need, with tests, or ask the platform to list it`;
}

function featureFindings(
  row: CrateRow,
  feature: string,
  list: CrateList,
  defaults: ReadonlyMap<string, ReadonlySet<string>> | undefined,
): string[] {
  const refusal = list.refused.find(
    (entry) =>
      entry.name === row.name && entry.features?.includes(feature) === true,
  );
  if (refusal !== undefined)
    return [
      feature === 'default'
        ? `${row.name}: its default features are refused: set default-features = false (${refusal.instead})`
        : `${row.name}: feature ${feature} is refused: use ${refusal.instead}`,
    ];
  if (feature === 'default')
    return row.defaultFeatures
      ? []
      : [
          `${row.name}: its row refuses the default features: set default-features = false`,
        ];
  if (row.features !== undefined)
    return row.features.includes(feature)
      ? []
      : [
          `${row.name}: feature ${feature} is not on its row of the curated list (allowed: ${row.features.join(', ') || 'none'})`,
        ];
  const set = defaults?.get(row.name);
  if (set === undefined)
    return [
      `${row.name}: feature ${feature} cannot be held against the crate's default features, which are not fetched: run cargo fetch, or list the feature on its row`,
    ];
  return set.has(feature)
    ? []
    : [
        `${row.name}: feature ${feature} is not among the crate's default features, the only ones its row allows`,
      ];
}

/** A version as Cargo's metadata prints its requirement: a bare version is a caret one. */
export function cargoReq(version: string): string {
  return /^\d/u.test(version) ? `^${version}` : version;
}

// ---- npm ----

/** The findings on one `package.json`. */
export function npmFindings(
  file: string,
  manifest: unknown,
  list: NpmList,
  repo: readonly string[],
): Finding[] {
  if (!isRecord(manifest)) return [{ file, message: 'not a JSON object' }];
  const dir = posix.dirname(file);
  const sections = [
    ...NPM_SHIPPED.map((key) => ({ key, dev: false })),
    { key: NPM_DEV, dev: true },
  ];
  return sections.flatMap(({ key, dev }) => {
    const deps = manifest[key];
    if (deps === undefined) return [];
    if (!isRecord(deps)) return [{ file, message: `${key} is not an object` }];
    return Object.entries(deps).flatMap(([name, spec]) =>
      packageFindings(name, String(spec), { dev, dir, list, repo }).map(
        (message) => ({ file, message: `${key}: ${message}` }),
      ),
    );
  });
}

function packageFindings(
  name: string,
  spec: string,
  context: {
    readonly dev: boolean;
    readonly dir: string;
    readonly list: NpmList;
    readonly repo: readonly string[];
  },
): string[] {
  if (context.dev && name === HARNESS_PACKAGE) return [];
  if (spec.startsWith('workspace:')) return [];
  if (PATH_SPEC.test(spec)) {
    const target = spec.replace(/^(?:file:|link:)/u, '');
    const base = context.repo[0] ?? '.';
    return inside(context.repo, resolve(base, context.dir, target))
      ? []
      : [
          `${name}: a path dependency outside the repo (${spec}) is outside code; only packages of the curated list, or code in this repo`,
        ];
  }
  if (REMOTE_SPEC.test(spec) || GITHUB_SHORTHAND.test(spec))
    return [
      `${name}: ${spec.replace(/#.*$/u, '')} fetches outside code from a git host or a URL; only registry packages of the curated list`,
    ];
  const real = spec.startsWith('npm:') ? aliasTarget(spec) : name;
  if (real.startsWith(KIT_SCOPE)) return [];
  const use = context.list.packages.get(real);
  if (use === undefined)
    return [
      `${real} is not on the curated list: write the part you need, with tests, or ask the platform to list it`,
    ];
  return use === 'dev' && !context.dev
    ? [
        `${real} is curated for build and test only: move it to devDependencies, so it never ships`,
      ]
    : [];
}

function inside(roots: readonly string[], path: string): boolean {
  return roots.some((root) => {
    const rel = relative(root, resolve(root, path));
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
}

/** The package an `npm:<name>@<range>` alias installs. */
function aliasTarget(spec: string): string {
  const rest = spec.slice('npm:'.length);
  const at = rest.indexOf('@', rest.startsWith('@') ? 1 : 0);
  return at === -1 ? rest : rest.slice(0, at);
}

function parseJson(text: string): unknown {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed;
  } catch {
    return undefined;
  }
}

function unique(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = `${finding.file ?? ''}\n${finding.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface CuratedConfig {
  /** The repo-relative directory holding `crates.toml` and `npm.toml`. */
  readonly list: string;
  /** Globs of the manifests the list holds; empty: every manifest. */
  readonly paths: readonly string[];
}

export interface CrateList {
  readonly crates: ReadonlyMap<string, CrateRow>;
  readonly refused: readonly Refusal[];
}

export interface CrateRow {
  readonly name: string;
  /** The only features a dependency may name; undefined: the crate's defaults. */
  readonly features: readonly string[] | undefined;
  /** False where the default features are refused. */
  readonly defaultFeatures: boolean;
  /** The requirement a decision fixed. */
  readonly version: string | undefined;
  readonly use: Use;
}

export interface Refusal {
  readonly name: string;
  /** Only these features are refused; undefined: the whole crate. */
  readonly features: readonly string[] | undefined;
  readonly instead: string;
}

export interface NpmList {
  readonly packages: ReadonlyMap<string, Use>;
}

export type Use = 'runtime' | 'dev';

interface CargoPackage {
  readonly name: string;
  readonly manifest: string;
  readonly dependencies: readonly CargoDependency[];
}

/** One member's dependency as `cargo metadata` prints it. */
interface CargoDependency {
  readonly name: string;
  readonly source: string | undefined;
  readonly req: string;
  readonly kind: string | undefined;
  readonly usesDefaultFeatures: boolean;
  readonly features: readonly string[];
  readonly path: string | undefined;
}
