/**
 * The Cargo half of the `curated-deps` rule (`curated-deps.ts`).
 *
 * `cargo metadata --no-deps` runs once per workspace and gives every
 * member's direct dependencies of every kind and target, `workspace = true`
 * ones resolved, and the member's own `[features]` table. For each
 * dependency:
 *
 * - a path dependency inside the repo (after symbolic links) passes:
 *   workspace members, the crate's own dev-dependency on itself; one
 *   outside the repo is red;
 * - its source must be crates.io or a registry `curated.cargoRegistries`
 *   names: a git dependency and any other registry are red;
 * - a `[[refused]]` crate is red, and so is a crate with no `[[crate]]` row;
 * - a row with `use = "dev"` allows only a dev-dependency: a normal or a
 *   build-dependency on it is red;
 * - a row's `version` is a pin a decision fixed: the requirement must be
 *   that pin (`0.3.34` is Cargo's `^0.3.34`);
 * - features, named on the dependency or through the member's `[features]`
 *   (`dep/feat`, `dep?/feat`): a refused feature is red. A row with
 *   `features` allows those and no others. A row with
 *   `default-features = false` refuses the default set, and without
 *   `features` allows no feature at all. A row with neither allows the
 *   default set and each feature in it, read from `cargo metadata` with the
 *   crates already fetched (the versions the requirement allows), and only
 *   when such a feature occurs.
 *
 * Sources Cargo's metadata does not show are refused outright: `[patch]`
 * and `[replace]` in a workspace's root manifest, and `[patch]`, `[source]`
 * and `paths` in a `.cargo/config.toml` in the repo. Metadata that cannot be
 * read, and a package manifest in scope that no metadata names, are red.
 */
import { join, posix, relative } from 'node:path';
import { inside, parseJson } from './curated-lists.ts';
import type { CrateList, CrateRow } from './curated-lists.ts';
import { exec, isRecord } from './shared.ts';
import type { Finding } from './shared.ts';

const CARGO_TIMEOUT_MS = 60_000;
/** crates.io, through git and through its sparse index. */
const CRATES_IO = [
  'registry+https://github.com/rust-lang/crates.io-index',
  'sparse+https://index.crates.io/',
];
const MANIFEST = 'Cargo.toml';
/** Cargo configuration in the repo. */
const CARGO_CONFIG = /(?:^|\/)\.cargo\/config(?:\.toml)?$/u;
/** Keys of a Cargo configuration that swap where crates come from. */
const CONFIG_SWAPS = ['patch', 'source', 'paths'];

/**
 * The findings of every Cargo workspace the manifests belong to, from its
 * shallowest manifest in scope, and of the Cargo configurations in the repo.
 */
export async function cargoFindings(
  root: string,
  manifests: readonly string[],
  files: readonly string[],
  context: CargoContext,
  env: Record<string, string | undefined>,
): Promise<Finding[]> {
  const covered = new Set<string>();
  const findings: Finding[] = [];
  const byDepth = manifests.toSorted(
    (a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b),
  );
  for (const manifest of byDepth) {
    if (covered.has(manifest)) continue;
    covered.add(manifest);
    const dir = join(root, posix.dirname(manifest));
    const metadata = await cargoMetadata(dir, env, true);
    const workspace = metadata.ok ? readWorkspace(metadata.value) : undefined;
    if (workspace === undefined) {
      findings.push({
        file: manifest,
        message: metadata.ok
          ? 'cargo metadata printed no workspace it could read'
          : metadata.message,
      });
      findings.push(...(await patchFindings(root, manifest)));
      continue;
    }
    const packages = workspace.packages.map((pkg) => ({
      ...pkg,
      manifest: repoPath(context.repo, pkg.manifest),
    }));
    for (const pkg of packages) covered.add(pkg.manifest);
    const rootManifest = repoPath(context.repo, join(workspace.root, MANIFEST));
    covered.add(rootManifest);
    findings.push(...(await patchFindings(root, rootManifest)));
    const held = packages.filter((pkg) => manifests.includes(pkg.manifest));
    const defaults = needsDefaults(held, context)
      ? await crateDefaults(dir, env)
      : undefined;
    findings.push(...crateFindings(held, context, defaults));
  }
  findings.push(
    ...(await unnamedPackages(root, manifests, covered)),
    ...(await configFindings(
      root,
      files.filter((file) => CARGO_CONFIG.test(file)),
    )),
  );
  return findings;
}

/** A path relative to the repo, with `/`; the path itself when outside. */
function repoPath(roots: readonly string[], path: string): string {
  for (const root of roots) {
    const rel = relative(root, path);
    if (
      !rel.startsWith('..') &&
      !posix.isAbsolute(rel) &&
      !/^[a-z]:/iu.test(rel)
    )
      return rel.split('\\').join('/');
  }
  return path;
}

/** The workspace root and members of `cargo metadata` output; undefined when it has none. */
export function readWorkspace(metadata: unknown): Workspace | undefined {
  if (
    !isRecord(metadata) ||
    !Array.isArray(metadata.packages) ||
    !Array.isArray(metadata.workspace_members) ||
    typeof metadata.workspace_root !== 'string'
  )
    return undefined;
  const members = new Set(metadata.workspace_members);
  const packages = metadata.packages.flatMap((pkg: unknown) => {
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
    return [
      {
        name: pkg.name,
        manifest: pkg.manifest_path,
        dependencies,
        features: featureTable(pkg.features),
      },
    ];
  });
  return members.size === packages.length
    ? { root: metadata.workspace_root, packages }
    : undefined;
}

function cargoDependency(dep: unknown): CargoDependency[] {
  if (!isRecord(dep) || typeof dep.name !== 'string') return [];
  return [
    {
      name: dep.name,
      rename: typeof dep.rename === 'string' ? dep.rename : undefined,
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

function featureTable(value: unknown): Record<string, readonly string[]> {
  if (!isRecord(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([name, enables]) => [
      name,
      Array.isArray(enables)
        ? enables.filter((entry) => typeof entry === 'string')
        : [],
    ]),
  );
}

/** `[patch]` and `[replace]` in a workspace's root manifest: refused. */
async function patchFindings(root: string, file: string): Promise<Finding[]> {
  const manifest = await readToml(root, file);
  if (manifest === undefined) return [];
  const patched = isRecord(manifest.patch)
    ? Object.keys(manifest.patch).map((source) => `[patch.${source}]`)
    : [];
  if (manifest.replace !== undefined) patched.push('[replace]');
  return patched.map((table) => ({
    file,
    message: `${table} swaps crates for the whole build, out of sight of the dependency list; the curated list allows no patch or replacement: depend on the listed crate itself`,
  }));
}

/** `[patch]`, `[source]` and `paths` in the repo's Cargo configurations: refused. */
async function configFindings(
  root: string,
  configs: readonly string[],
): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const file of configs) {
    const config = await readToml(root, file);
    if (config === undefined) {
      findings.push({ file, message: 'is not valid TOML' });
      continue;
    }
    for (const key of CONFIG_SWAPS)
      if (config[key] !== undefined)
        findings.push({
          file,
          message: `${key === 'paths' ? 'paths' : `[${key}]`} swaps where crates come from, out of sight of the dependency list; the curated list allows no patch, source replacement or path override`,
        });
  }
  return findings;
}

/** Package manifests in scope that no workspace's metadata named: they would pass unread. */
async function unnamedPackages(
  root: string,
  manifests: readonly string[],
  covered: ReadonlySet<string>,
): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const file of manifests) {
    if (covered.has(file)) continue;
    const manifest = await readToml(root, file);
    if (manifest === undefined || isRecord(manifest.package))
      findings.push({
        file,
        message:
          'cargo metadata named no package for this manifest, so its dependencies were not read; make it a workspace member',
      });
  }
  return findings;
}

async function readToml(
  root: string,
  file: string,
): Promise<Record<string, unknown> | undefined> {
  const handle = Bun.file(join(root, file));
  if (!(await handle.exists())) return undefined;
  try {
    const parsed: unknown = Bun.TOML.parse(await handle.text());
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether a feature occurs that only the crate's default set can allow:
 * its row has no `features` and keeps the defaults.
 */
function needsDefaults(
  packages: readonly CargoPackage[],
  context: CargoContext,
): boolean {
  return packages.some((pkg) =>
    featureUses(pkg).some(({ dep, feature }) => {
      const row = context.list.crates.get(dep.name);
      return (
        !local(dep, context.repo) &&
        row?.features === undefined &&
        row?.defaultFeatures === true &&
        feature !== 'default'
      );
    }),
  );
}

/**
 * The default features of each fetched crate version, from `cargo metadata`
 * with dependencies; undefined when they are not fetched.
 */
async function crateDefaults(
  dir: string,
  env: Record<string, string | undefined>,
): Promise<readonly FetchedCrate[] | undefined> {
  const metadata = await cargoMetadata(dir, env, false);
  const value = metadata.ok ? metadata.value : undefined;
  if (!isRecord(value) || !Array.isArray(value.packages)) return undefined;
  return value.packages.flatMap((pkg: unknown) =>
    isRecord(pkg) &&
    typeof pkg.name === 'string' &&
    typeof pkg.version === 'string'
      ? [
          {
            name: pkg.name,
            version: pkg.version,
            source: typeof pkg.source === 'string' ? pkg.source : undefined,
            defaults: defaultClosure(pkg.features),
          },
        ]
      : [],
  );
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
      message: `cargo metadata failed: ${result.stderr.trim().split('\n').slice(-3).join(' ') || `exit ${result.code}`}`,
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

/** The findings on the members' direct dependencies and the features they switch on. */
export function crateFindings(
  packages: readonly CargoPackage[],
  context: CargoContext,
  fetched?: readonly FetchedCrate[],
): Finding[] {
  return packages.flatMap((pkg) => {
    const messages = pkg.dependencies.flatMap((dep) =>
      dependencyFindings(dep, context),
    );
    for (const { dep, feature, via } of featureUses(pkg)) {
      if (dep.path !== undefined || sourceProblem(dep, context) !== undefined)
        continue;
      const row = context.list.crates.get(dep.name);
      if (row === undefined) continue;
      messages.push(
        ...featureFindings(row, feature, context.list, () =>
          defaultsOf(dep, fetched),
        ).map((message) =>
          via === undefined ? message : `[features] ${via}: ${message}`,
        ),
      );
    }
    return messages.map((message) => ({ file: pkg.manifest, message }));
  });
}

/** Each feature a member switches on for a dependency, with where it is named. */
function featureUses(pkg: CargoPackage): FeatureUse[] {
  const uses: FeatureUse[] = pkg.dependencies.flatMap((dep) =>
    [...(dep.usesDefaultFeatures ? ['default'] : []), ...dep.features].map(
      (feature) => ({ dep, feature, via: undefined }),
    ),
  );
  for (const [name, enables] of Object.entries(pkg.features))
    for (const entry of enables) {
      const slash = entry.indexOf('/');
      if (slash === -1) continue;
      const key = entry.slice(0, slash).replace(/\?$/u, '');
      const feature = entry.slice(slash + 1);
      for (const dep of pkg.dependencies)
        if ((dep.rename ?? dep.name) === key)
          uses.push({ dep, feature, via: name });
    }
  return uses;
}

function dependencyFindings(
  dep: CargoDependency,
  context: CargoContext,
): string[] {
  const { name } = dep;
  const { list } = context;
  if (dep.path !== undefined)
    return local(dep, context.repo)
      ? []
      : [
          `${name}: a path dependency outside the repo (${dep.path}) is outside code; only crates of the curated list, or code in this repo`,
        ];
  const source = sourceProblem(dep, context);
  if (source !== undefined) return [source];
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
  return findings;
}

function local(dep: CargoDependency, repo: readonly string[]): boolean {
  return dep.path !== undefined && inside(repo, dep.path);
}

/** Why a registry dependency's source is not allowed; undefined when it is. */
function sourceProblem(
  dep: CargoDependency,
  context: CargoContext,
): string | undefined {
  const source = dep.source ?? 'no source';
  if (source.startsWith('git+'))
    return `${dep.name}: a git dependency (${source.replace(/#.*$/u, '')}) is outside code; only registry crates of the curated list`;
  return [...CRATES_IO, ...context.registries].includes(source)
    ? undefined
    : `${dep.name}: from ${source}, a registry the curated list does not allow; only crates.io${context.registries.length === 0 ? '' : ' and curated.cargoRegistries'}`;
}

function unlistedCrate(name: string, list: CrateList): string {
  const partly = list.refused.find((refusal) => refusal.name === name);
  return `${name} is not on the curated list${partly === undefined ? '' : ` (use ${partly.instead})`}: write the part you need, with tests, or ask the platform to list it`;
}

/**
 * The default features of the fetched versions a dependency's requirement
 * allows, from its source; undefined when none is fetched.
 */
function defaultsOf(
  dep: CargoDependency,
  fetched: readonly FetchedCrate[] | undefined,
): ReadonlySet<string> | undefined {
  const range = dep.req.replaceAll(/,\s*/gu, ' ');
  const versions = (fetched ?? []).filter(
    (crate) =>
      crate.name === dep.name &&
      crate.source === dep.source &&
      Bun.semver.satisfies(crate.version, range),
  );
  return versions.length === 0
    ? undefined
    : new Set(versions.flatMap((crate) => [...crate.defaults]));
}

function featureFindings(
  row: CrateRow,
  feature: string,
  list: CrateList,
  defaults: () => ReadonlySet<string> | undefined,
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
  if (!row.defaultFeatures)
    return [
      `${row.name}: feature ${feature} is not on the curated list: its row refuses the default features and lists none, so it allows no feature; the row must list it`,
    ];
  const set = defaults();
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

export interface CargoContext {
  readonly list: CrateList;
  /** The repo's root as given and as the file system resolves it. */
  readonly repo: readonly string[];
  /** Registry sources allowed beside crates.io. */
  readonly registries: readonly string[];
}

export interface Workspace {
  readonly root: string;
  readonly packages: readonly CargoPackage[];
}

export interface CargoPackage {
  readonly name: string;
  readonly manifest: string;
  readonly dependencies: readonly CargoDependency[];
  /** The member's own `[features]` table. */
  readonly features: Readonly<Record<string, readonly string[]>>;
}

interface FeatureUse {
  readonly dep: CargoDependency;
  readonly feature: string;
  /** The member's feature that names it, for `dep/feat`; undefined on the dependency itself. */
  readonly via: string | undefined;
}

/** One member's dependency as `cargo metadata` prints it. */
interface CargoDependency {
  readonly name: string;
  /** The name the member uses for it (`foo = { package = "bar" }`). */
  readonly rename: string | undefined;
  readonly source: string | undefined;
  readonly req: string;
  readonly kind: string | undefined;
  readonly usesDefaultFeatures: boolean;
  readonly features: readonly string[];
  readonly path: string | undefined;
}

interface FetchedCrate {
  readonly name: string;
  readonly version: string;
  readonly source: string | undefined;
  readonly defaults: ReadonlySet<string>;
}
