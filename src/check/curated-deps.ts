import { realpath } from 'node:fs/promises';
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
 * - `kitRegistry`: the registry the kit's scope resolves to. With it, the
 *   kit's packages may come from a registry, and `bunfig.toml`
 *   (`[install.scopes]`) or `.npmrc` must map the scope to it.
 *
 * Both lists are read and validated whenever `curated` is set. The Cargo
 * half is `curated-cargo.ts`, the npm half `curated-npm.ts`. Without
 * `curated` the rule passes.
 */
import { isAbsolute, join, posix, resolve } from 'node:path';
import { cargoFindings } from './curated-cargo.ts';
import { parseCrateList, parseJson, parseNpmList } from './curated-lists.ts';
import { KIT_SCOPE, npmFindings } from './curated-npm.ts';
import { isRecord, passed, repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'curated-deps';
const CRATES_FILE = 'crates.toml';
const NPM_FILE = 'npm.toml';
const MANIFESTS = ['Cargo.toml', 'package.json'];

/** `curated` in `harness.config.ts`: a directory, or `{ list, paths, cargoRegistries, kitRegistry }`. */
export function parseCuratedConfig(value: unknown): CuratedConfig | undefined {
  if (value === undefined) return undefined;
  const raw = typeof value === 'string' ? { list: value } : value;
  if (!isRecord(raw) || !isRepoDir(raw.list))
    throw configError(
      'curated',
      'a repo-relative directory holding crates.toml and npm.toml, or { list, paths, cargoRegistries, kitRegistry }',
    );
  const paths = stringList(raw.paths, 'curated.paths', 'manifest globs');
  const cargoRegistries = stringList(
    raw.cargoRegistries,
    'curated.cargoRegistries',
    'registry sources',
  );
  const { kitRegistry } = raw;
  if (
    kitRegistry !== undefined &&
    (typeof kitRegistry !== 'string' || !/^https?:\/\//u.test(kitRegistry))
  )
    throw configError('curated.kitRegistry', 'a registry URL');
  return {
    list: raw.list,
    paths,
    cargoRegistries,
    ...(kitRegistry === undefined ? {} : { kitRegistry }),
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
  const manifests = all.filter(
    (file) =>
      globs.length === 0 || globs.some(({ match }) => match.match(file)),
  );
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
  if (typeof npm !== 'string') {
    const context = {
      list: npm,
      repo,
      kitRegistry: config.kitRegistry !== undefined,
    };
    for (const file of manifests.filter(
      (path) => posix.basename(path) === 'package.json',
    )) {
      const text = await Bun.file(join(root, file)).text();
      findings.push(...npmFindings(file, parseJson(text), context));
    }
  }
  if (config.kitRegistry !== undefined)
    findings.push(...(await scopeFindings(root, config.kitRegistry)));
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

/**
 * Whether `bunfig.toml` or `.npmrc` maps the kit's scope to `kitRegistry`;
 * a finding when neither does.
 */
async function scopeFindings(
  root: string,
  registry: string,
): Promise<Finding[]> {
  const want = registry.replace(/\/+$/u, '');
  const mapped: string[] = [];
  const bunfig = Bun.file(join(root, 'bunfig.toml'));
  if (await bunfig.exists()) {
    try {
      const parsed: unknown = Bun.TOML.parse(await bunfig.text());
      const install = isRecord(parsed) ? parsed.install : undefined;
      const scopes = isRecord(install) ? install.scopes : undefined;
      if (isRecord(scopes))
        for (const key of [KIT_SCOPE, KIT_SCOPE.slice(1)]) {
          const entry = scopes[key];
          const url = isRecord(entry) ? entry.url : entry;
          if (typeof url === 'string') mapped.push(url);
        }
    } catch {
      // An unreadable bunfig maps nothing; the finding below says so.
    }
  }
  const npmrc = Bun.file(join(root, '.npmrc'));
  if (await npmrc.exists())
    for (const line of (await npmrc.text()).split('\n')) {
      const [key, value] = line.split('=', 2).map((part) => part.trim());
      if (key === `${KIT_SCOPE}:registry` && value !== undefined)
        mapped.push(value);
    }
  return mapped.some((url) => url.replace(/\/+$/u, '') === want)
    ? []
    : [
        {
          message: `curated.kitRegistry is ${registry}, but neither bunfig.toml ([install.scopes]) nor .npmrc maps ${KIT_SCOPE} to it: an unmapped scope resolves on the public registry`,
        },
      ];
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
  /** The registry the kit's scope resolves to; unset: the kit's packages come from the repo only. */
  readonly kitRegistry?: string;
}
