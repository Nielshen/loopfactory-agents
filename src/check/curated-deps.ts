/**
 * The `curated-deps` rule: an app depends only on what the curated list
 * allows (the kit's `curated/README.md`). `curated` in `harness.config.ts`
 * names the list, a repo-relative directory holding `crates.toml` and
 * `npm.toml`, as a string or as an object:
 *
 * - `list`: that directory. A product that installs the kit as a package
 *   names its copy under `node_modules` (`node_modules/loopfactory-kit/curated`):
 *   a path needs no resolution and works offline.
 * - `paths`: globs of the manifests (`Cargo.toml`, `package.json`) the list
 *   holds, default every manifest in the repo. A glob that matches no
 *   manifest is red, so a typo cannot turn the rule off.
 * - `cargoRegistries`: registry sources allowed beside crates.io, as
 *   `cargo metadata` prints them (`sparse+https://…/`).
 *
 * Both lists are read and validated whenever `curated` is set. The Cargo
 * half is `curated-cargo.ts`, the npm half `curated-npm.ts`, which holds Bun's forms
 * of `package.json`. The root `package.json`'s catalogs, overrides,
 * resolutions and patches apply to every workspace, so they are held
 * whatever `paths` says. A `pnpm-workspace.yaml` in scope or at the root is
 * red, as its catalogs and overrides would go unread. Every `.npmrc` and
 * `bunfig.toml` in the repo may name only npm's own registry. Without
 * `curated` the rule passes.
 */
import { realpath } from 'node:fs/promises';
import { isAbsolute, join, posix, resolve } from 'node:path';
import { cargoFindings } from './curated-cargo.ts';
import { parseCrateList, parseJson, parseNpmList } from './curated-lists.ts';
import type { NpmList } from './curated-lists.ts';
import { catalogNames, npmFindings, registryFindings } from './curated-npm.ts';
import { isRecord, passed, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'curated-deps';
const CRATES_FILE = 'crates.toml';
const NPM_FILE = 'npm.toml';
const MANIFESTS = ['Cargo.toml', 'package.json'];

/** `curated` in `harness.config.ts`: a directory, or `{ list, paths, cargoRegistries }`. */
export function parseCuratedConfig(value: unknown): CuratedConfig | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === 'string' ? { list: value } : value;
  if (!isRecord(raw) || !isRepoDir(raw.list))
    throw configError(
      'curated',
      'a repo-relative directory holding crates.toml and npm.toml, or { list, paths, cargoRegistries }',
    );
  const paths = stringList(raw.paths, 'curated.paths', 'manifest globs');
  const cargoRegistries = stringList(
    raw.cargoRegistries,
    'curated.cargoRegistries',
    'registry sources',
  );
  return {
    list: raw.list,
    paths,
    cargoRegistries,
  };
}

function stringList(value: unknown, key: string, what: string): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    !value.every((item) => typeof item === 'string' && item.trim() !== '')
  )
    throw configError(key, `a list of ${what}`);
  return value.map(String);
}

function configError(key: string, expected: string): Error {
  return new Error(`harness.config.ts: ${key} must be ${expected}`);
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
  const findings: Finding[] = [];
  const crates = await readList(root, config.list, CRATES_FILE, parseCrateList);
  const npm = await readList(root, config.list, NPM_FILE, parseNpmList);
  for (const list of [crates, npm])
    if (typeof list === 'string') findings.push({ message: list });
  const files = await repoFiles(root);
  const all = files.filter((file) => MANIFESTS.includes(posix.basename(file)));
  const globs = config.paths.map((glob) => ({
    glob,
    match: new Bun.Glob(glob),
  }));
  for (const { glob, match } of globs)
    if (!all.some((file) => match.match(file)))
      findings.push({
        message: `curated.paths: ${glob} matches no Cargo.toml or package.json, so the list holds nothing there`,
      });
  const inScope = (file: string): boolean =>
    globs.length === 0 || globs.some(({ match }) => match.match(file));
  const manifests = all.filter((file) => inScope(file));
  const repo = [...new Set([resolve(root), await realpath(root)])];
  if (typeof crates !== 'string') {
    const cargo = manifests.filter(
      (file) => posix.basename(file) === 'Cargo.toml',
    );
    findings.push(
      ...(await cargoFindings(
        root,
        cargo,
        files,
        { list: crates, repo, registries: config.cargoRegistries },
        env,
      )),
    );
  }
  if (typeof npm !== 'string')
    findings.push(
      ...(await packageFindings(root, files, manifests, npm, repo)),
    );
  for (const file of files)
    if (
      posix.basename(file) === 'pnpm-workspace.yaml' &&
      (inScope(file) || file === 'pnpm-workspace.yaml')
    )
      findings.push({
        file,
        message:
          'only Bun workspaces are supported: the catalogs and overrides of a pnpm workspace would go unread; declare the workspace in package.json',
      });
  return { rule: RULE, findings: unique(findings), notices: [] };
}

/**
 * The findings on the `package.json` files in scope, and on the root one's
 * catalogs, overrides, resolutions and patches, which apply to every
 * workspace, whatever `paths` says; and on the repo's npm registry settings.
 */
async function packageFindings(
  root: string,
  files: readonly string[],
  manifests: readonly string[],
  list: NpmList,
  repo: readonly string[],
): Promise<Finding[]> {
  const read = async (file: string): Promise<unknown> =>
    parseJson(await Bun.file(join(root, file)).text());
  const rootManifest = files.includes('package.json')
    ? await read('package.json')
    : undefined;
  const context = { list, repo, catalogs: catalogNames(rootManifest) };
  const findings: Finding[] = [];
  const held = manifests.filter(
    (file) => posix.basename(file) === 'package.json',
  );
  for (const file of held)
    findings.push(...npmFindings(file, await read(file), context));
  if (rootManifest !== undefined && !held.includes('package.json'))
    findings.push(
      ...npmFindings('package.json', rootManifest, context, 'swaps'),
    );
  findings.push(...(await registryFindings(root, files)));
  return findings;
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
  /** Registry sources allowed beside crates.io. */
  readonly cargoRegistries: readonly string[];
}
