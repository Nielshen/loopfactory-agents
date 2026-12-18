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
 * - A spec has one of a closed set of forms; any other is red (`jsr:`,
 *   `portal:`, `patch:`, `git+…`, `github:`, a URL, `owner/repo`, …):
 *   - a version range or a dist-tag, held by the package's name;
 *   - `npm:<name>@<range>`, held by the package it installs, whose range
 *     must be a range or a tag too;
 *   - `catalog:`, held by the package's name (the catalog entry is held
 *     where it is written);
 *   - `workspace:`, which passes;
 *   - a file spec as npm reads one (`.`, `..`, `./`, `../`, `/`, `~/`, a
 *     drive letter, `file:`, `link:`, a tarball name), which passes inside
 *     the repo after symbolic links; `~/` is the home directory, so outside.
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
/** What a version range or a dist-tag never holds: a protocol, a path, a ref. */
const NOT_A_RANGE = /[:/\\#]/u;
/** The forms a spec may take, for the message. */
const FORMS =
  'a version range or tag, npm:, catalog:, workspace:, or a path in the repo';
/** What npm-package-arg reads as a file or directory. */
const FILE_SPEC = /^(?:file:|link:|\.|~\/|\/|\\|[a-z]:)/iu;
const TARBALL = /\.(?:tgz|tar\.gz|tar)$/iu;
/** A protocol of two letters or more: one letter is a Windows drive. */
const PROTOCOL = /^[a-z][a-z\d+.-]+:/iu;
/** The last package of an override or resolution key: `a/b`, `**\/@s/b`, `b@^1`. */
const KEY_PACKAGE = /(@[^/@]+\/[^/@]+|[^/@]+)(?:@[^/]*)?$/u;

/** The findings on one `package.json`. */
export function npmFindings(
  file: string,
  manifest: unknown,
  context: NpmContext,
): Finding[] {
  if (!isRecord(manifest)) return [{ file, message: 'not a JSON object' }];
  const held = { ...context, dir: posix.dirname(file) };
  const entries: Entry[] = [
    ...SHIPPED.flatMap((key) => plainEntries(manifest[key], key, 'shipped')),
    ...plainEntries(manifest.devDependencies, 'devDependencies', 'dev'),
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
  if (spec.startsWith('workspace:')) return [];
  if (FILE_SPEC.test(spec) || (TARBALL.test(spec) && !PROTOCOL.test(spec)))
    return inRepo(spec.replace(/^(?:file:|link:)/u, ''), context)
      ? []
      : [
          `${name}: a path dependency outside the repo (${spec}) is outside code; only packages of the curated list, or code in this repo`,
        ];
  const alias = spec.startsWith('npm:') ? aliasOf(spec) : undefined;
  const range = alias?.range ?? spec;
  if (spec !== 'catalog:' && NOT_A_RANGE.test(range))
    return [
      `${name}: ${spec.replace(/#.*$/u, '')} is not a form the curated list allows (${FORMS}); git, URLs and other protocols fetch outside code`,
    ];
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

/** Whether a path, relative to the manifest, lies in the repo; `~/` is home, so outside. */
function inRepo(
  path: string,
  context: NpmContext & { readonly dir: string },
): boolean {
  if (path.startsWith('~/')) return false;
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

export interface NpmContext {
  readonly list: NpmList;
  /** The repo's root as given and as the file system resolves it. */
  readonly repo: readonly string[];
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
