/**
 * How a Cargo project's packages build, for the `loosened` rule: a closed
 * set the shape owns, as for the cargo configuration.
 *
 * - A build script the shape does not have (`build.rs` beside a package's
 *   `Cargo.toml`, or `package.build`) is a finding: it can set
 *   `CLIPPY_ARGS` or `CLIPPY_CONF_DIR` for its crate
 *   (`cargo::rustc-env=…`) and so change what clippy checks.
 * - Every package in the project must be a member of the root workspace,
 *   as the steps run with `--workspace`: one the root's `members` and its
 *   path dependencies do not reach is never linted, tested or documented.
 *   `default-members` and `exclude` in the root, and a `[workspace]` in any
 *   other `Cargo.toml` (a crate that builds outside this workspace, with its
 *   own lints and without clippy's forbid set), are findings.
 */
import { posix } from 'node:path';
import { isRecord } from '../check/shared.ts';
import type { LooseningFinding } from './toolchain.ts';

const MANIFEST = 'Cargo.toml';
const BUILD_SCRIPT = 'build.rs';
const DEPENDENCY_TABLES = [
  'dependencies',
  'dev-dependencies',
  'build-dependencies',
];

/**
 * The findings on the project's manifests (by project-relative path) and
 * files, against the shape's rendered files.
 */
export function workspaceFindings(
  manifests: ReadonlyMap<string, Record<string, unknown>>,
  files: ReadonlySet<string>,
  shape: ReadonlySet<string>,
): LooseningFinding[] {
  const findings: LooseningFinding[] = [];
  const found = (file: string, message: string): void => {
    findings.push({ file, message });
  };
  const root = manifests.get(MANIFEST);
  const workspace = isRecord(root?.workspace) ? root.workspace : {};
  for (const key of ['default-members', 'exclude'])
    if (workspace[key] !== undefined)
      found(
        MANIFEST,
        `[workspace] ${key} leaves crates out of the steps, which run with --workspace; list every crate in members`,
      );
  for (const [path, manifest] of manifests) {
    if (path !== MANIFEST && isRecord(manifest.workspace))
      found(
        path,
        'a second [workspace]: its crates build outside the project, with their own lints and without the forbidden lints; make it a member of the root workspace',
      );
    const script = buildScript(path, manifest, files);
    if (script !== undefined && !shape.has(script))
      found(
        script,
        "a build script the shape does not have: it can set CLIPPY_ARGS or CLIPPY_CONF_DIR for its crate and change what clippy checks; build-time code belongs in the shape's tooling",
      );
  }
  const reached = members(manifests, workspace);
  for (const [path, manifest] of manifests)
    if (isRecord(manifest.package) && !reached.has(posix.dirname(path)))
      found(
        path,
        'not a member of the root workspace: --workspace does not build it, so no lint, test or doc runs on it; add it to [workspace] members',
      );
  return findings;
}

/** The project-relative build script of a package, if it has one. */
function buildScript(
  path: string,
  manifest: Record<string, unknown>,
  files: ReadonlySet<string>,
): string | undefined {
  if (!isRecord(manifest.package)) return undefined;
  const build = manifest.package.build;
  if (build === false) return undefined;
  const dir = posix.dirname(path);
  if (typeof build === 'string') return posix.join(dir, build);
  const auto = posix.join(dir, BUILD_SCRIPT);
  return build === true || files.has(auto) ? auto : undefined;
}

/**
 * The package directories the root workspace holds: the root package, the
 * `members` globs, and the path dependencies they reach inside the project.
 */
function members(
  manifests: ReadonlyMap<string, Record<string, unknown>>,
  workspace: Record<string, unknown>,
): Set<string> {
  const globs = (
    Array.isArray(workspace.members) ? workspace.members : []
  ).flatMap((glob) =>
    typeof glob === 'string' ? [new Bun.Glob(posix.normalize(glob))] : [],
  );
  const packages = new Map(
    [...manifests]
      .filter(([, manifest]) => isRecord(manifest.package))
      .map(([path, manifest]) => [posix.dirname(path), manifest]),
  );
  const reached = new Set(
    [...packages.keys()].filter(
      (dir) => dir === '.' || globs.some((glob) => glob.match(dir)),
    ),
  );
  const queue = [...reached];
  const rootDependencies = pathDependencies('.', workspace);
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
    const manifest = packages.get(dir) ?? {};
    for (const next of [
      ...pathDependencies(dir, manifest),
      ...(dir === '.' ? rootDependencies : []),
    ])
      if (packages.has(next) && !reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
  }
  return reached;
}

/** The project-relative directories of a manifest's path dependencies, in every dependency table. */
function pathDependencies(
  dir: string,
  manifest: Record<string, unknown>,
): string[] {
  const target = isRecord(manifest.target) ? manifest.target : {};
  const tables = [
    manifest,
    ...Object.values(target).filter((table) => isRecord(table)),
  ].flatMap((table) =>
    DEPENDENCY_TABLES.map((name) => table[name]).filter((deps) =>
      isRecord(deps),
    ),
  );
  return tables.flatMap((deps) =>
    Object.values(deps).flatMap((dependency) =>
      isRecord(dependency) && typeof dependency.path === 'string'
        ? [posix.normalize(posix.join(dir, dependency.path))]
        : [],
    ),
  );
}
