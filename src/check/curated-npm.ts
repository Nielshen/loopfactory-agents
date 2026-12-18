/**
 * The npm half of the `curated-deps` rule (`curated-deps.ts`), on one
 * `package.json`:
 *
 * - `dependencies`, `peerDependencies` and `optionalDependencies` ship;
 *   `devDependencies` are build and test only. A package needs a
 *   `[[package]]` row, and a row with `use = "dev"` is red where it ships.
 * - Every value that can swap what is installed is held the same way,
 *   wherever it is used: `overrides` (npm, Bun; nested), `resolutions`
 *   (Yarn, Bun), `pnpm.overrides`, and Bun's `catalog` and `catalogs`, at the
 *   top level or under `workspaces`. A `$name` reference is the direct
 *   dependency's own spec, held there.
 * - A spec has one of a closed set of forms, lowercase; any other is red
 *   (`jsr:`, `portal:`, `patch:`, `git+…`, `github:`, a URL, `owner/repo`, an
 *   absolute or home path, a drive letter, `FILE:`, a tarball name, …):
 *   - a version range or a dist-tag, held by the package's name;
 *   - `npm:<name>@<range>`, held by the package it installs, whose range
 *     must be a range or a tag too;
 *   - `catalog:` or `catalog:<name>` with a name the root `package.json`
 *     defines, held by the package's name (the catalog entry is held where
 *     it is written);
 *   - `workspace:` with a range, `*`, `^` or `~`, which passes;
 *   - a path: `.`, `..`, `./…`, `../…`, the same after `file:` or `link:`,
 *     or after `workspace:`, which passes when it resolves inside the repo
 *     after symbolic links.
 * - `patchedDependencies` and `pnpm.patchedDependencies` name patch files:
 *   each must lie in the repo.
 * - The kit's own packages (`@loopfactory/*`) pass only as `workspace:` or a
 *   path in the repo: from a registry, the scope could resolve on the
 *   public one.
 * - The harness itself passes as a dev dependency (the `pins` rule holds
 *   its form). Versions are the kit's pins, not the list's: a range is not
 *   this rule's concern.
 */
import { posix } from 'node:path';
import { HARNESS_PACKAGE } from '../harness-facts.ts';
import { inside } from './curated-lists.ts';
import type { NpmList } from './curated-lists.ts';
import { isRecord } from './shared.ts';
import type { Finding } from './shared.ts';

/** The kit's own packages. */
const KIT_SCOPE = '@loopfactory';
const SHIPPED = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;
/** A version range or a dist-tag: no protocol, path or ref, and no leading dot. */
const RANGE_OR_TAG = /^(?!\.)[\w*^~<>=|.\s+-]*$/u;
/** A name Bun reads as a local tarball, not a tag. */
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/iu;
/** The path forms: `.`, `..`, `./…`, `../…`. */
const PATH_FORM = /^\.{1,2}(?:\/.*)?$/u;
/** Prefixes a path may follow. */
const PATH_PREFIXES = ['file:', 'link:', 'workspace:', ''];
/** A catalog's name. */
const CATALOG_NAME = /^[\w.-]+$/u;
/** The forms a spec may take, for the message. */
const FORMS =
  'a version range or tag, npm:, catalog:, workspace: with a range, or ./ or ../ in the repo';
/** The one npm registry packages may come from. */
const NPM_REGISTRY = 'https://registry.npmjs.org';
/** The last package of an override or resolution key: `a/b`, `**\/@s/b`, `b@^1`. */
const KEY_PACKAGE = /(@[^/@]+\/[^/@]+|[^/@]+)(?:@[^/]*)?$/u;

/** The findings on one `package.json`. */
export function npmFindings(
  file: string,
  manifest: unknown,
  context: NpmContext,
  tables: 'all' | 'swaps' = 'all',
): Finding[] {
  if (!isRecord(manifest)) return [{ file, message: 'not a JSON object' }];
  const held = { ...context, dir: posix.dirname(file) };
  const entries: Entry[] = [
    ...(tables === 'all'
      ? [
          ...SHIPPED.flatMap((key) =>
            plainEntries(manifest[key], key, 'shipped'),
          ),
          ...plainEntries(manifest.devDependencies, 'devDependencies', 'dev'),
        ]
      : []),
    ...swapEntries(manifest),
  ];
  return [
    ...entries.flatMap((entry) =>
      entry.problem === undefined
        ? packageFindings(entry, held).map((message) => ({
            file,
            message: `${entry.where}: ${message}`,
          }))
        : [{ file, message: entry.problem }],
    ),
    ...patchFindings(manifest, held).map((message) => ({ file, message })),
  ];
}

/** Patch files of `patchedDependencies` outside the repo. */
function patchFindings(
  manifest: Record<string, unknown>,
  context: NpmContext & { readonly dir: string },
): string[] {
  const pnpm = isRecord(manifest.pnpm) ? manifest.pnpm : {};
  return [
    ['patchedDependencies', manifest.patchedDependencies],
    ['pnpm.patchedDependencies', pnpm.patchedDependencies],
  ].flatMap(([where, table]) => {
    if (table === undefined) return [];
    if (!isRecord(table)) return [`${String(where)} is not an object`];
    return Object.entries(table).flatMap(([name, patch]) =>
      typeof patch === 'string' && inRepo(patch, context)
        ? []
        : [
            `${String(where)}: ${name}: the patch ${String(patch)} is outside the repo; a patch to a package is code in this repo`,
          ],
    );
  });
}

/** The entries of every table that can swap what is installed. */
function swapEntries(manifest: Record<string, unknown>): Entry[] {
  const pnpm = isRecord(manifest.pnpm) ? manifest.pnpm : {};
  const workspaces = isRecord(manifest.workspaces) ? manifest.workspaces : {};
  return [
    ...nested(manifest.overrides, 'overrides', undefined),
    ...nested(manifest.resolutions, 'resolutions', undefined),
    ...nested(pnpm.overrides, 'pnpm.overrides', undefined),
    ...catalogEntries(manifest, 'catalog'),
    ...catalogEntries(workspaces, 'workspaces.catalog'),
  ];
}

/** Override or resolution values, nested ones too; `.` is the parent's own. */
function nested(
  value: unknown,
  where: string,
  parent: string | undefined,
): Entry[] {
  if (value === undefined) return [];
  if (!isRecord(value))
    return [
      {
        name: '',
        spec: '',
        where,
        section: 'swap',
        problem: `${where} is not an object`,
      },
    ];
  return Object.entries(value).flatMap(([key, spec]) => {
    const name = key === '.' ? parent : KEY_PACKAGE.exec(key)?.[1];
    if (isRecord(spec)) return nested(spec, `${where}.${key}`, name);
    if (name === undefined || String(spec).startsWith('$')) return [];
    return [{ name, spec: String(spec), where, section: 'swap' as const }];
  });
}

/** Bun's `catalog` and named `catalogs` under a table. */
function catalogEntries(
  table: Record<string, unknown>,
  where: string,
): Entry[] {
  const named = isRecord(table.catalogs) ? table.catalogs : {};
  return [
    ...plainEntries(table.catalog, where, 'swap'),
    ...Object.entries(named).flatMap(([group, catalog]) =>
      plainEntries(catalog, `${where}s.${group}`, 'swap'),
    ),
  ];
}

/** A dependency table's entries; a table of the wrong shape is a problem. */
function plainEntries(
  value: unknown,
  where: string,
  section: Section,
): Entry[] {
  if (value === undefined) return [];
  if (!isRecord(value))
    return [
      {
        name: '',
        spec: '',
        where,
        section,
        problem: `${where} is not an object`,
      },
    ];
  return Object.entries(value).map(([name, spec]) => ({
    name,
    spec: String(spec),
    where,
    section,
  }));
}

function packageFindings(
  entry: Entry,
  context: NpmContext & { readonly dir: string },
): string[] {
  const { name, spec } = entry;
  if (entry.section === 'dev' && name === HARNESS_PACKAGE) return [];
  const path = pathOf(spec);
  if (path !== undefined)
    return inRepo(path, context)
      ? []
      : [
          `${name}: a path dependency outside the repo (${spec}) is outside code; only packages of the curated list, or code in this repo`,
        ];
  const form = formProblem(spec, context);
  if (form !== undefined) return [`${name}: ${form}`];
  if (spec.startsWith('workspace:')) return [];
  const alias = spec.startsWith('npm:') ? aliasOf(spec) : undefined;
  const real = alias?.name ?? name;
  if (real.startsWith(`${KIT_SCOPE}/`))
    return [
      `${real}: the kit's packages come as workspace: or a path in the repo, never from a registry, where the scope could resolve on the public one`,
    ];
  const use = context.list.packages.get(real);
  if (use === undefined)
    return [
      `${real} is not on the curated list: write the part you need, with tests, or ask the platform to list it`,
    ];
  return use === 'dev' && entry.section === 'shipped'
    ? [
        `${real} is curated for build and test only: move it to devDependencies, so it never ships`,
      ]
    : [];
}

/** The path a spec names in one of the path forms; undefined for any other spec. */
function pathOf(spec: string): string | undefined {
  for (const prefix of PATH_PREFIXES)
    if (spec.startsWith(prefix) && PATH_FORM.test(spec.slice(prefix.length)))
      return spec.slice(prefix.length);
  return undefined;
}

/** Why a spec that is not a path is not one of the allowed forms; undefined when it is. */
function formProblem(spec: string, context: NpmContext): string | undefined {
  const refused = `${spec.replace(/#.*$/u, '')} is not a form the curated list allows (${FORMS}); git, URLs, other protocols and other paths fetch outside code`;
  if (spec.startsWith('workspace:')) {
    const range = spec.slice('workspace:'.length);
    return RANGE_OR_TAG.test(range) && range !== '' ? undefined : refused;
  }
  if (spec.startsWith('catalog:')) {
    const catalog = spec.slice('catalog:'.length);
    if (catalog === '') return undefined;
    if (!CATALOG_NAME.test(catalog)) return refused;
    return context.catalogs.has(catalog)
      ? undefined
      : `${spec}: the root package.json defines no catalog ${catalog}`;
  }
  const range = spec.startsWith('npm:') ? aliasOf(spec).range : spec;
  return RANGE_OR_TAG.test(range) && !TARBALL.test(range) ? undefined : refused;
}

/** Whether a path, relative to the manifest, lies in the repo; `~` is home, so outside. */
function inRepo(
  path: string,
  context: NpmContext & { readonly dir: string },
): boolean {
  if (path.startsWith('~')) return false;
  const base = context.repo[0] ?? '.';
  return inside(context.repo, posix.resolve(base, context.dir, path));
}

/** The package an `npm:<name>@<range>` alias installs, and its range. */
function aliasOf(spec: string): { name: string; range: string } {
  const rest = spec.slice('npm:'.length);
  const at = rest.indexOf('@', rest.startsWith('@') ? 1 : 0);
  return at === -1
    ? { name: rest, range: '' }
    : { name: rest.slice(0, at), range: rest.slice(at + 1) };
}

/** The named catalogs the root `package.json` defines, at the top or under `workspaces`. */
export function catalogNames(manifest: unknown): Set<string> {
  if (!isRecord(manifest)) return new Set();
  const workspaces = isRecord(manifest.workspaces) ? manifest.workspaces : {};
  return new Set(
    [manifest.catalogs, workspaces.catalogs].flatMap((table) =>
      isRecord(table) ? Object.keys(table) : [],
    ),
  );
}

/**
 * The registry settings of the repo's `.npmrc` and `bunfig.toml` files:
 * any `registry` other than npm's own is red, a scope's too. There is no
 * precedence to work out, since every value must be the same.
 */
export async function registryFindings(
  root: string,
  files: readonly string[],
): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const file of files) {
    const name = posix.basename(file);
    if (name !== '.npmrc' && name !== 'bunfig.toml') continue;
    const text = await Bun.file(posix.join(root, file)).text();
    const settings =
      name === '.npmrc' ? npmrcRegistries(text) : bunfigRegistries(text);
    if (settings === undefined) {
      findings.push({ file, message: 'is not valid TOML' });
      continue;
    }
    for (const [key, value] of settings)
      if (value.replace(/\/+$/u, '') !== NPM_REGISTRY)
        findings.push({
          file,
          message: `${key} is ${value}: npm packages come from ${NPM_REGISTRY}/ only`,
        });
  }
  return findings;
}

/** `registry` and `@scope:registry` lines of an `.npmrc`. */
function npmrcRegistries(text: string): [string, string][] {
  return text.split('\n').flatMap((line) => {
    const eq = line.indexOf('=');
    if (eq === -1 || /^\s*[#;]/u.test(line)) return [];
    const key = line.slice(0, eq).trim();
    const value = line
      .slice(eq + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/u, '$2');
    return key === 'registry' || /^@[^:]+:registry$/u.test(key)
      ? [[key, value]]
      : [];
  });
}

/** `[install] registry` and `[install.scopes]` of a `bunfig.toml`; undefined when it is not TOML. */
function bunfigRegistries(text: string): [string, string][] | undefined {
  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(text);
  } catch {
    return undefined;
  }
  const install =
    isRecord(parsed) && isRecord(parsed.install) ? parsed.install : {};
  const scopes = isRecord(install.scopes) ? install.scopes : {};
  return [
    ...(install.registry === undefined
      ? []
      : [['install.registry', install.registry] as const]),
    ...Object.entries(scopes).map(
      ([scope, entry]) => [`install.scopes.${scope}`, entry] as const,
    ),
  ].map(([key, entry]) => {
    const url = isRecord(entry) ? entry.url : entry;
    return [key, typeof url === 'string' ? url : JSON.stringify(entry)];
  });
}

export interface NpmContext {
  readonly list: NpmList;
  /** The repo's root as given and as the file system resolves it. */
  readonly repo: readonly string[];
  /** The named catalogs of the root `package.json`. */
  readonly catalogs: ReadonlySet<string>;
}

interface Entry {
  readonly name: string;
  readonly spec: string;
  /** The table it is in, for the message. */
  readonly where: string;
  readonly section: Section;
  /** A table of the wrong shape. */
  readonly problem?: string;
}

/** `shipped` and `dev` are dependency tables; `swap` the tables that replace what is installed. */
type Section = 'shipped' | 'dev' | 'swap';
