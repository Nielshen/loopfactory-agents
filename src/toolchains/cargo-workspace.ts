/**
 * How a Cargo project's packages build, for the `loosened` rule: a closed
 * set the shape owns, as for the cargo configuration.
 *
 * - A build script runs at build time and can set `CLIPPY_ARGS` or
 *   `CLIPPY_CONF_DIR` for its crate (`cargo::rustc-env=…`), so it is part
 *   of the set by content: a package's `build.rs` must be one of the
 *   shape's copies (the `build.rs` the shape renders, or a file of
 *   `shapes/<shape>/allowed/`; line endings aside), and a
 *   `package.build` that names another file is a finding. A build script
 *   that mentions `rustc-env=CLIPPY` or `CLIPPY_ARGS` is a finding even as
 *   a copy, a cheap tripwire for a copy that changes.
 * - Every package in the project must be a member of the root workspace,
 *   as the steps run with `--workspace`: one the root's `members` and the
 *   path dependencies of members do not reach is never linted, tested or
 *   documented. `exclude` in the root, a `[workspace]` in any other
 *   `Cargo.toml` (a crate that builds outside this workspace, with its own
 *   lints) and a path dependency outside the project are findings.
 *   `default-members` is not: `--workspace` ignores it.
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
/** What a build script needs to change clippy's arguments for its crate. */
const CLIPPY_ENV = /rustc-env\s*=\s*CLIPPY|CLIPPY_ARGS/u;

/**
 * The findings on the project's manifests (by project-relative path),
 * against its files' text and the shape's build scripts.
 */
export function workspaceFindings(
  manifests: ReadonlyMap<string, Record<string, unknown>>,
  files: ReadonlyMap<string, string>,
  allowedScripts: readonly string[],
): LooseningFinding[] {
  const findings: LooseningFinding[] = [];
  const root = manifests.get(MANIFEST);
  const workspace = isRecord(root?.workspace) ? root.workspace : {};
  if (workspace.exclude !== undefined)
    findings.push({
      file: MANIFEST,
      message:
        '[workspace] exclude leaves crates out of the steps, which run with --workspace; list every crate in members',
    });
  const allowed = new Set(allowedScripts.map((text) => lines(text)));
  for (const [path, manifest] of manifests) {
    if (path !== MANIFEST && isRecord(manifest.workspace))
      findings.push({
        file: path,
        message:
          'a second [workspace]: its crates build outside the project, with their own lints and without the forbidden lints; make it a member of the root workspace',
      });
    findings.push(
      ...outsideDependencies(path, manifest, workspace),
      ...buildScriptFindings(path, manifest, files, allowed),
    );
  }
  const reached = members(manifests, workspace);
  for (const [path, manifest] of manifests)
    if (isRecord(manifest.package) && !reached.has(posix.dirname(path)))
      findings.push({
        file: path,
        message:
          'not a member of the root workspace: --workspace does not build it, so no lint, test or doc runs on it; add it to [workspace] members',
      });
  return findings;
}

/** The path dependencies of a manifest that lie outside the project. */
function outsideDependencies(
  path: string,
  manifest: Record<string, unknown>,
  workspace: Record<string, unknown>,
): LooseningFinding[] {
  const declared =
    path === MANIFEST && isRecord(workspace.dependencies)
      ? Object.values(workspace.dependencies).flatMap((entry) =>
          isRecord(entry) && typeof entry.path === 'string'
            ? [posix.normalize(entry.path)]
            : [],
        )
      : [];
  return [
    ...new Set([...pathDependencies(path, manifest, workspace), ...declared]),
  ]
    .filter(
      (dir) => dir === '..' || dir.startsWith('../') || dir.startsWith('/'),
    )
    .map((dir) => ({
      file: path,
      message: `a path dependency outside the project (${dir}): no step lints, tests or documents it; make it a member of the root workspace inside the project`,
    }));
}

/** A package's build script, held against the shape's copies. */
function buildScriptFindings(
  path: string,
  manifest: Record<string, unknown>,
  files: ReadonlyMap<string, string>,
  allowed: ReadonlySet<string>,
): LooseningFinding[] {
  if (!isRecord(manifest.package)) return [];
  const build = manifest.package.build;
  if (build === false) return [];
  if (typeof build === 'string' && posix.normalize(build) !== BUILD_SCRIPT)
    return [
      {
        file: path,
        message: `package.build names ${build}: a build script is the shape's build.rs or none`,
      },
    ];
  const script = posix.join(posix.dirname(path), BUILD_SCRIPT);
  const text = files.get(script);
  if (text === undefined) return [];
  if (CLIPPY_ENV.test(text))
    return [
      {
        file: script,
        message:
          "a build script that sets clippy's environment (rustc-env=CLIPPY…, CLIPPY_ARGS): it changes what clippy checks for its crate",
      },
    ];
  return allowed.has(lines(text))
    ? []
    : [
        {
          file: script,
          message:
            "a build script that is not the shape's copy: it runs at build time and can set CLIPPY_ARGS or CLIPPY_CONF_DIR for its crate; use the shape's build.rs byte for byte, or none",
        },
      ];
}

/** Text with `\n` line endings. */
function lines(text: string): string {
  return text.replaceAll('\r\n', '\n');
}

/**
 * The package directories the root workspace holds: the root package, the
 * `members` globs, and the path dependencies they reach.
 */
function members(
  manifests: ReadonlyMap<string, Record<string, unknown>>,
  workspace: Record<string, unknown>,
): Set<string> {
  const globs = (
    Array.isArray(workspace.members) ? workspace.members : []
  ).flatMap((glob) =>
    typeof glob === 'string'
      ? [new Bun.Glob(posix.normalize(glob).replace(/\/+$/u, ''))]
      : [],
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
  for (let dir = queue.shift(); dir !== undefined; dir = queue.shift())
    for (const next of pathDependencies(
      posix.join(dir, MANIFEST),
      packages.get(dir) ?? {},
      workspace,
    ))
      if (packages.has(next) && !reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
  return reached;
}

/**
 * The project-relative directories of a manifest's path dependencies, in
 * every dependency table, a `workspace = true` one through the root's
 * `[workspace.dependencies]`.
 */
function pathDependencies(
  path: string,
  manifest: Record<string, unknown>,
  workspace: Record<string, unknown>,
): string[] {
  const dir = posix.dirname(path);
  const shared = isRecord(workspace.dependencies) ? workspace.dependencies : {};
  const target = isRecord(manifest.target) ? manifest.target : {};
  return [manifest, ...Object.values(target).filter((table) => isRecord(table))]
    .flatMap((table) =>
      DEPENDENCY_TABLES.map((name) => table[name]).filter((deps) =>
        isRecord(deps),
      ),
    )
    .flatMap((deps) =>
      Object.entries(deps).flatMap(([name, dependency]) => {
        if (!isRecord(dependency)) return [];
        if (typeof dependency.path === 'string')
          return [posix.normalize(posix.join(dir, dependency.path))];
        const entry = shared[name];
        return dependency.workspace === true &&
          isRecord(entry) &&
          typeof entry.path === 'string'
          ? [posix.normalize(entry.path)]
          : [];
      }),
    );
}
