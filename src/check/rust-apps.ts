/**
 * The wasm apps of a repo and the Rust code built into each, for the
 * boundary rules `host-seam` and `manifest-names`.
 *
 * - **An app** is a directory with `app.toml` beside a `Cargo.toml`
 *   (ADR 0014's layout). A component without `app.toml`, such as a
 *   platform's own, is no app. An `app.toml` inside test data is no app
 *   either: below the `tests/`, `benches/`, `examples/`, `fixtures/` or
 *   `testdata/` directory at the root of the crate above it, or, with no
 *   crate above it, below a `fixtures/`, `testdata/` or `tests/` directory
 *   of another project (the harness's own fixtures).
 * - **Its crates** are the app's own and every crate it reaches through
 *   path dependencies: normal, build and target tables, `workspace = true`
 *   through the workspace's `[workspace.dependencies]`, and the workspace's
 *   `[patch]` and `[replace]` paths. That is the code Cargo compiles into
 *   the component, wherever it lies; a dev-dependency builds only tests.
 * - **Their sources** are the `.rs` files below each crate's directory,
 *   other crates' directories aside, without the crate's `tests/`,
 *   `benches/`, `examples/`, `fixtures/` and `testdata/` directories and
 *   without the files of a module declared under `#[cfg(test)]`
 *   (`#[cfg(test)] mod tests;` makes `tests.rs` and `tests/` test code).
 *   Other test code, inline `#[cfg(test)]` items and files that start with
 *   `#![cfg(test)]`, is blanked by the rules themselves (`cfgTestRanges`).
 *
 * The manifests are read as TOML, not through cargo, so the rules run
 * without a toolchain. A path that leaves the repo, or names a directory
 * without a `Cargo.toml` among the files, is not followed.
 */
import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import { cfgTestRanges, rustViews } from './rust-source.ts';
import { isRecord } from './shared.ts';

const APP_MANIFEST = 'app.toml';
const CARGO_MANIFEST = 'Cargo.toml';
/** Directories at a crate's root that hold no code of the crate itself. */
const CRATE_TEST_DIRS = new Set([
  'tests',
  'benches',
  'examples',
  'fixtures',
  'testdata',
]);
/** Directories of another project that hold test data. */
const TEST_DATA_DIRS = new Set(['tests', 'fixtures', 'testdata']);
const DEPENDENCY_TABLES = ['dependencies', 'build-dependencies'];
/** Files whose submodules live in their own directory, not in one named after them. */
const ROOT_FILES = new Set(['lib.rs', 'main.rs', 'mod.rs', 'build.rs']);
const TEST_MODULE = /\bmod\s+(?:r#)?(\w+)\s*;/gu;

/** Every app of the repo with the production Rust files built into it. */
export async function rustApps(
  root: string,
  files: readonly string[],
): Promise<RustApp[]> {
  const manifests = await cargoManifests(root, files);
  const apps = files
    .filter(
      (file) =>
        posix.basename(file) === APP_MANIFEST &&
        manifests.has(posix.dirname(file)),
    )
    .map((file) => posix.dirname(file))
    .filter((dir) => !insideTestData(dir, manifests));
  const sourcesOf = new Map<string, Promise<string[]>>();
  const crateSourcesOnce = async (dir: string): Promise<string[]> => {
    const known = sourcesOf.get(dir);
    if (known !== undefined) return known;
    const made = crateSources(root, dir, files, manifests);
    sourcesOf.set(dir, made);
    return made;
  };
  return Promise.all(
    apps.map(async (dir) => {
      const crates = reachable(dir, manifests);
      const sources = await Promise.all(crates.map(crateSourcesOnce));
      return { dir, crates, sources: [...new Set(sources.flat())].toSorted() };
    }),
  );
}

/** Every `Cargo.toml` of the files, parsed, by directory; one that does not parse is an empty table. */
async function cargoManifests(
  root: string,
  files: readonly string[],
): Promise<Map<string, Record<string, unknown>>> {
  const entries = await Promise.all(
    files
      .filter((file) => posix.basename(file) === CARGO_MANIFEST)
      .map(async (file) => {
        let parsed: unknown;
        try {
          parsed = Bun.TOML.parse(await readFile(join(root, file), 'utf8'));
        } catch {
          parsed = {};
        }
        return [posix.dirname(file), isRecord(parsed) ? parsed : {}] as const;
      }),
  );
  return new Map(entries);
}

/** Whether an app directory is test data of the crate or the project above it. */
function insideTestData(
  dir: string,
  manifests: ReadonlyMap<string, Record<string, unknown>>,
): boolean {
  for (let above = parent(dir); above !== undefined; above = parent(above)) {
    const manifest = manifests.get(above);
    if (manifest === undefined) continue;
    if (!isRecord(manifest.package)) return false;
    const first = relative(dir, above).split('/')[0] ?? '';
    return CRATE_TEST_DIRS.has(first);
  }
  return dir.split('/').some((segment) => TEST_DATA_DIRS.has(segment));
}

/** The crates an app's crate reaches through path dependencies, itself first. */
function reachable(
  app: string,
  manifests: ReadonlyMap<string, Record<string, unknown>>,
): string[] {
  const seen = new Set([app]);
  const queue = [app];
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift())
    for (const next of pathDependencies(dir, manifests))
      if (manifests.has(next) && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
  return [...seen];
}

/** The repo-relative directories of a crate's path dependencies, its workspace's patches included. */
function pathDependencies(
  dir: string,
  manifests: ReadonlyMap<string, Record<string, unknown>>,
): string[] {
  const manifest = manifests.get(dir) ?? {};
  const workspaceDir = workspaceOf(dir, manifests);
  const workspaceManifest =
    workspaceDir === undefined ? {} : (manifests.get(workspaceDir) ?? {});
  const workspace = isRecord(workspaceManifest.workspace)
    ? workspaceManifest.workspace
    : {};
  const shared = isRecord(workspace.dependencies) ? workspace.dependencies : {};
  const target = isRecord(manifest.target) ? manifest.target : {};
  const tables = [manifest, ...Object.values(target)]
    .filter((table) => isRecord(table))
    .flatMap((table) =>
      DEPENDENCY_TABLES.map((name) => table[name]).filter((deps) =>
        isRecord(deps),
      ),
    );
  const paths = tables.flatMap((deps) =>
    Object.entries(deps).flatMap(([name, entry]) => {
      if (!isRecord(entry)) return [];
      if (typeof entry.path === 'string') return [join2(dir, entry.path)];
      const inherited = shared[name];
      return entry.workspace === true &&
        workspaceDir !== undefined &&
        isRecord(inherited) &&
        typeof inherited.path === 'string'
        ? [join2(workspaceDir, inherited.path)]
        : [];
    }),
  );
  const patches =
    workspaceDir === undefined
      ? []
      : overridePaths(workspaceDir, workspaceManifest);
  return [...paths, ...patches].filter((path) => path !== undefined);
}

/** The paths of a workspace root's `[patch.*]` and `[replace]` entries. */
function overridePaths(
  dir: string,
  manifest: Record<string, unknown>,
): (string | undefined)[] {
  const patch = isRecord(manifest.patch) ? Object.values(manifest.patch) : [];
  const replace = isRecord(manifest.replace) ? [manifest.replace] : [];
  return [...patch, ...replace]
    .filter((table) => isRecord(table))
    .flatMap((table) => Object.values(table))
    .flatMap((entry) =>
      isRecord(entry) && typeof entry.path === 'string'
        ? [join2(dir, entry.path)]
        : [],
    );
}

/** The workspace root of a crate as Cargo finds it: the nearest directory from it up with a `workspace` table. */
function workspaceOf(
  dir: string,
  manifests: ReadonlyMap<string, Record<string, unknown>>,
): string | undefined {
  for (let at: string | undefined = dir; at !== undefined; at = parent(at))
    if (isRecord(manifests.get(at)?.workspace)) return at;
  return undefined;
}

/** The production `.rs` files of one crate. */
async function crateSources(
  root: string,
  dir: string,
  files: readonly string[],
  manifests: ReadonlyMap<string, Record<string, unknown>>,
): Promise<string[]> {
  const candidates = files.filter(
    (file) =>
      file.endsWith('.rs') &&
      isUnder(file, dir) &&
      !CRATE_TEST_DIRS.has(relative(file, dir).split('/')[0] ?? '') &&
      ownCrate(file, manifests) === dir,
  );
  const testModules = (
    await Promise.all(
      candidates.map(async (file) =>
        testModulesOf(file, await readFile(join(root, file), 'utf8')),
      ),
    )
  ).flat();
  return candidates.filter(
    (file) =>
      !testModules.some(
        (module) => file === `${module}.rs` || file.startsWith(`${module}/`),
      ),
  );
}

/** The crate a file belongs to: the nearest directory above it with a `Cargo.toml`. */
function ownCrate(
  file: string,
  manifests: ReadonlyMap<string, Record<string, unknown>>,
): string | undefined {
  for (let at = parent(file); at !== undefined; at = parent(at))
    if (manifests.has(at)) return at;
  return undefined;
}

/** The repo paths, without `.rs`, of the modules a file declares under `#[cfg(test)]`. */
function testModulesOf(file: string, text: string): string[] {
  const { masked } = rustViews(text);
  const name = posix.basename(file);
  const base = ROOT_FILES.has(name)
    ? posix.dirname(file)
    : posix.join(posix.dirname(file), name.slice(0, -'.rs'.length));
  return cfgTestRanges(masked).flatMap(([start, end]) =>
    [...masked.slice(start, end).matchAll(TEST_MODULE)].map((match) =>
      posix.join(base, match[1] ?? ''),
    ),
  );
}

/** A repo-relative join; undefined when the path leaves the repo. */
function join2(dir: string, path: string): string | undefined {
  const joined = posix.normalize(posix.join(dir, path)).replace(/\/+$/u, '');
  return joined === '..' || joined.startsWith('../') || joined.startsWith('/')
    ? undefined
    : joined || '.';
}

/** The parent of a repo path; undefined above the root. */
function parent(path: string): string | undefined {
  return path === '.' ? undefined : posix.dirname(path);
}

function relative(path: string, dir: string): string {
  return dir === '.' ? path : path.slice(dir.length + 1);
}

/** Whether a repo file lies in a directory (`.` is the root). */
function isUnder(file: string, dir: string): boolean {
  return dir === '.' || file.startsWith(`${dir}/`);
}

export interface RustApp {
  /** The app's directory, with `app.toml` and `Cargo.toml`. */
  readonly dir: string;
  /** The directories of the crates built into it, its own first. */
  readonly crates: readonly string[];
  /** Their production `.rs` files, repo-relative and sorted. */
  readonly sources: readonly string[];
}
