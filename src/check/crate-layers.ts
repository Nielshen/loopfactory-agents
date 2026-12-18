/**
 * The `crate-layers` rule (docs/guides/wasm-app-architecture.md, "Dependencies
 * point inward"): each crate of a Cargo workspace depends only on the
 * crates of its row in `rust.layers` of `harness.config.ts` (the
 * rust-wasm shape is to render it; until then a repo writes it):
 *
 * ```ts
 * rust: {
 *   layers: {
 *     'app-domain': { deps: ['serde', 'thiserror'], pure: true },
 *     'app-api': { deps: ['app-domain', 'serde', 'garde'], pure: true },
 *     app: { deps: ['app-api', 'app-domain', 'axum', 'wit-bindgen'] },
 *   },
 * },
 * ```
 *
 * - The crates and their declared dependencies come from `cargo metadata
 *   --no-deps` in every Cargo project of `projects` (else the root), so
 *   `workspace = true`, renames and target tables are read as Cargo reads
 *   them. A normal or build dependency outside the row is red;
 *   dev-dependencies build only the crate's tests and are left out.
 * - A crate with no row is red, so a new crate cannot sidestep the table,
 *   and so is a row that names no crate of any workspace.
 * - Every root of a `pure` crate's library and binaries starts with
 *   `#![forbid(unsafe_code)]` among its inner attributes.
 *
 * Without `rust.layers` the rule passes and runs nothing. With it, `check`
 * needs cargo with the toolchain the project pins (as the cargo steps do);
 * without cargo the finding says so. It fails at every `check.lint`
 * level: it is a boundary.
 */
import { realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { ProjectConfig } from '../harness-config.ts';
import { closingBracket, rustViews } from './rust-source.ts';
import { exec, isRecord, passed } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'crate-layers';
const METADATA = [
  'cargo',
  'metadata',
  '--format-version',
  '1',
  '--no-deps',
  '--offline',
];
const METADATA_TIMEOUT_MS = 60_000;
/** Target kinds whose root is the crate's own code: tests, examples, benches and build scripts aside. */
const ROOT_KINDS = new Set([
  'lib',
  'rlib',
  'dylib',
  'cdylib',
  'staticlib',
  'proc-macro',
  'bin',
]);
/** The exit code `exec` gives a command it could not start. */
const NOT_FOUND = 127;
/** Lines of cargo's error output a finding quotes. */
const ERROR_LINES = 10;

export async function checkCrateLayers(
  root: string,
  layers: CrateLayers | undefined,
  projects: readonly ProjectConfig[] | undefined,
  env: Readonly<Record<string, string | undefined>>,
): Promise<RuleResult> {
  if (layers === undefined) return passed(RULE);
  const base = await realpath(root);
  const dirs = [
    ...new Set((projects ?? [{ path: '.' }]).map((project) => project.path)),
  ];
  const cargoDirs = (
    await Promise.all(
      dirs.map(async (dir) =>
        (await Bun.file(join(base, dir, 'Cargo.toml')).exists())
          ? dir
          : undefined,
      ),
    )
  ).filter((dir) => dir !== undefined);
  const read = await Promise.all(
    cargoDirs.map(async (dir) => workspacePackages(base, dir, env)),
  );
  const findings: Finding[] = read.flatMap((result) => result.findings);
  const packages = new Map(
    read.flatMap((result) => result.packages).map((pkg) => [pkg.id, pkg]),
  );
  const texts = await rootTexts([...packages.values()], layers);
  findings.push(
    ...layerFindings([...packages.values()], layers, texts, base).toSorted(
      (a, b) => (a.file ?? '').localeCompare(b.file ?? ''),
    ),
  );
  if (read.every((result) => result.findings.length === 0))
    for (const name of Object.keys(layers))
      if (![...packages.values()].some((pkg) => pkg.name === name))
        findings.push({
          file: 'harness.config.ts',
          message: `rust.layers has a row for ${name}, which no Cargo workspace of the repo has; remove the row or fix its name`,
        });
  return { rule: RULE, findings, notices: [] };
}

/** The members of the workspace a project belongs to, from `cargo metadata`. */
async function workspacePackages(
  base: string,
  dir: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ packages: CargoPackage[]; findings: Finding[] }> {
  const result = await exec(METADATA, {
    cwd: join(base, dir),
    env,
    timeoutMs: METADATA_TIMEOUT_MS,
  });
  const where = dir === '.' ? 'Cargo.toml' : `${dir}/Cargo.toml`;
  if (result.code === NOT_FOUND)
    return {
      packages: [],
      findings: [
        {
          file: where,
          message:
            'cargo was not found, so the crate layers were not checked: install the toolchain the project pins (rust-toolchain.toml)',
        },
      ],
    };
  if (result.code !== 0)
    return {
      packages: [],
      findings: [
        {
          file: where,
          message: `cargo metadata failed, so the crate layers were not checked: ${result.stderr.trim().split('\n').slice(-ERROR_LINES).join('\n')}`,
        },
      ],
    };
  try {
    return { packages: parseMetadata(JSON.parse(result.stdout)), findings: [] };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      packages: [],
      findings: [{ file: where, message: `cargo metadata: ${reason}` }],
    };
  }
}

/** The workspace members of `cargo metadata --format-version 1` output. */
export function parseMetadata(value: unknown): CargoPackage[] {
  if (!isRecord(value) || !Array.isArray(value.packages))
    throw new Error('no packages in its output');
  const members = new Set(
    Array.isArray(value.workspace_members) ? value.workspace_members : [],
  );
  return value.packages.flatMap((entry: unknown) => {
    if (
      !isRecord(entry) ||
      typeof entry.id !== 'string' ||
      typeof entry.name !== 'string' ||
      typeof entry.manifest_path !== 'string' ||
      !members.has(entry.id)
    )
      return [];
    const dependencies = (
      Array.isArray(entry.dependencies) ? entry.dependencies : []
    ).flatMap((dep: unknown) =>
      isRecord(dep) && typeof dep.name === 'string'
        ? [
            {
              name: dep.name,
              kind: typeof dep.kind === 'string' ? dep.kind : 'normal',
            },
          ]
        : [],
    );
    const roots = (Array.isArray(entry.targets) ? entry.targets : []).flatMap(
      (target: unknown) =>
        isRecord(target) &&
        typeof target.src_path === 'string' &&
        Array.isArray(target.kind) &&
        target.kind.some((kind) => ROOT_KINDS.has(String(kind)))
          ? [target.src_path]
          : [],
    );
    return [
      {
        id: entry.id,
        name: entry.name,
        manifest: entry.manifest_path,
        dependencies,
        roots: [...new Set(roots)],
      },
    ];
  });
}

/** The text of every root of a pure crate, by absolute path; a missing file is left out. */
async function rootTexts(
  packages: readonly CargoPackage[],
  layers: CrateLayers,
): Promise<Map<string, string>> {
  const paths = packages
    .filter((pkg) => layers[pkg.name]?.pure === true)
    .flatMap((pkg) => pkg.roots);
  const texts = await Promise.all(
    paths.map(async (path) => {
      const file = Bun.file(path);
      return [
        path,
        (await file.exists()) ? await file.text() : undefined,
      ] as const;
    }),
  );
  return new Map(
    texts.flatMap(([path, text]) => (text === undefined ? [] : [[path, text]])),
  );
}

/** The findings on the packages against the table; `base` makes the paths repo-relative. */
export function layerFindings(
  packages: readonly CargoPackage[],
  layers: CrateLayers,
  texts: ReadonlyMap<string, string>,
  base: string,
): Finding[] {
  const findings: Finding[] = [];
  for (const pkg of packages) {
    const file = relative(base, pkg.manifest);
    const row = Object.hasOwn(layers, pkg.name) ? layers[pkg.name] : undefined;
    if (row === undefined) {
      findings.push({
        file,
        message: `${pkg.name} has no row in rust.layers of harness.config.ts: every crate names the crates it may depend on`,
      });
      continue;
    }
    const allowed = new Set(row.deps);
    const seen = new Set<string>();
    for (const dep of pkg.dependencies) {
      if (dep.kind === 'dev' || allowed.has(dep.name) || seen.has(dep.name))
        continue;
      seen.add(dep.name);
      findings.push({
        file,
        message: `${pkg.name} depends on ${dep.name}${dep.kind === 'build' ? ' (build)' : ''}, which is not in its row of rust.layers (${row.deps.join(', ') || 'nothing'}): dependencies point inward`,
      });
    }
    if (!row.pure) continue;
    for (const path of pkg.roots) {
      const text = texts.get(path);
      if (text !== undefined && forbidsUnsafe(text)) continue;
      findings.push({
        file: relative(base, path),
        line: 1,
        message: `${pkg.name} is a pure crate: its root starts with #![forbid(unsafe_code)]`,
      });
    }
  }
  return findings;
}

const FORBID = /^#!\[forbid\(([^()]*)\)\]$/u;

/** Whether one of the inner attributes a crate root starts with is `#![forbid(…unsafe_code…)]`. */
export function forbidsUnsafe(text: string): boolean {
  const { code, masked } = rustViews(text);
  let at = skipSpace(masked, 0);
  while (masked[at] === '#') {
    const bang = skipSpace(masked, at + 1);
    if (masked[bang] !== '!') return false;
    const open = skipSpace(masked, bang + 1);
    if (masked[open] !== '[') return false;
    const close = closingBracket(masked, open);
    const attribute = code.slice(at, close + 1).replaceAll(/\s+/gu, '');
    const lints = FORBID.exec(attribute)?.[1]?.split(',');
    if (lints?.includes('unsafe_code') === true) return true;
    at = skipSpace(masked, close + 1);
  }
  return false;
}

function skipSpace(text: string, from: number): number {
  let at = from;
  while (/\s/u.test(text[at] ?? '')) at += 1;
  return at;
}

export type CrateLayers = Readonly<Record<string, CrateLayer>>;

interface CrateLayer {
  /** The package names the crate may depend on. */
  readonly deps: readonly string[];
  /** Its roots must start with `#![forbid(unsafe_code)]`. */
  readonly pure: boolean;
}

export interface CargoPackage {
  readonly id: string;
  readonly name: string;
  /** Absolute path of its `Cargo.toml`. */
  readonly manifest: string;
  readonly dependencies: readonly CargoDependency[];
  /** Absolute paths of its library and binary roots. */
  readonly roots: readonly string[];
}

interface CargoDependency {
  /** The package name, a rename aside. */
  readonly name: string;
  /** `normal`, `build` or `dev`. */
  readonly kind: string;
}
