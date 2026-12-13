/**
 * What the import graph cannot see on its own. A file that still imports a
 * deleted (or, without rename detection, renamed) module no longer
 * resolves, so the graph has no edge to it: its unresolved specifiers are
 * mapped by hand, a relative one from the importing folder, an alias
 * through the `paths` of the `tsconfig` files above the importer, each with
 * the usual extensions and `index` files. A workspace package that does not
 * resolve (not linked yet) would silently drop importers, so it is an error.
 */
import { dirname, posix, resolve } from 'node:path';
import { isRecord } from '../check/shared.ts';
import type { UnresolvedImport } from '../import-graph.ts';
import type { Git } from '../quality/git.ts';

const EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];
const SOURCE_FOR = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
]);

/** Per deleted file, the files that still import it. */
export async function deletedImporters(
  git: Git,
  deleted: readonly string[],
  unresolved: readonly UnresolvedImport[],
): Promise<Map<string, Set<string>>> {
  const importers = new Map<string, Set<string>>();
  if (deleted.length === 0 || unresolved.length === 0) return importers;
  const gone = new Set(deleted);
  const configs = (
    await git.run([
      'ls-files',
      '-z',
      '--cached',
      '--others',
      '--exclude-standard',
      '--',
      'tsconfig*.json',
      '**/tsconfig*.json',
    ])
  )
    .split('\0')
    .filter((path) => path !== '' && !gone.has(path));
  const aliases = await aliasesOf(git, configs);
  for (const { file, specifier } of unresolved)
    for (const base of targetsOf(file, specifier, aliases))
      for (const candidate of candidates(base))
        if (gone.has(candidate)) {
          const set = importers.get(candidate) ?? new Set<string>();
          set.add(file);
          importers.set(candidate, set);
        }
  return importers;
}

/** Throws when a file imports a workspace package that does not resolve inside the repository. */
export async function checkWorkspaceLinks(
  top: string,
  unresolved: readonly UnresolvedImport[],
): Promise<void> {
  if (unresolved.length === 0) return;
  const workspaces = await workspaceNames(top);
  for (const { file, specifier } of unresolved) {
    const workspace = workspaces.find(
      (name) => specifier === name || specifier.startsWith(`${name}/`),
    );
    if (workspace !== undefined)
      throw new Error(
        `workspace package ${workspace} imported by ${file} does not resolve inside the repository; run bun install`,
      );
  }
}

/** The repository paths a specifier may name, before extensions. */
function targetsOf(
  file: string,
  specifier: string,
  aliases: readonly Alias[],
): string[] {
  if (specifier.startsWith('./') || specifier.startsWith('../'))
    return [posix.normalize(posix.join(posix.dirname(file), specifier))];
  const targets: string[] = [];
  for (const alias of aliases) {
    if (alias.dir !== '.' && !file.startsWith(`${alias.dir}/`)) continue;
    const star = alias.key.indexOf('*');
    const prefix = star === -1 ? alias.key : alias.key.slice(0, star);
    const suffix = star === -1 ? '' : alias.key.slice(star + 1);
    if (
      star === -1
        ? specifier !== alias.key
        : !specifier.startsWith(prefix) || !specifier.endsWith(suffix)
    )
      continue;
    const rest =
      star === -1
        ? ''
        : specifier.slice(prefix.length, specifier.length - suffix.length);
    for (const target of alias.targets)
      targets.push(
        posix.normalize(posix.join(alias.base, target.replace('*', rest))),
      );
  }
  return targets;
}

function candidates(base: string): string[] {
  const extension = posix.extname(base);
  const stem = base.slice(0, base.length - extension.length);
  return [
    base,
    ...(SOURCE_FOR.get(extension) ?? []).map((source) => `${stem}${source}`),
    ...EXTENSIONS.map((ext) => `${base}${ext}`),
    ...EXTENSIONS.map((ext) => `${base}/index${ext}`),
  ];
}

/** The `compilerOptions.paths` of every tsconfig file (its `extends` not followed). */
async function aliasesOf(
  git: Git,
  configs: readonly string[],
): Promise<Alias[]> {
  const aliases: Alias[] = [];
  for (const config of configs) {
    if (config.split('/').includes('node_modules')) continue;
    let parsed: unknown;
    try {
      parsed = Bun.JSONC.parse(
        await Bun.file(posix.join(git.cwd, config)).text(),
      );
    } catch {
      continue;
    }
    const options = isRecord(parsed) ? parsed.compilerOptions : undefined;
    const paths = isRecord(options) ? options.paths : undefined;
    if (!isRecord(options) || !isRecord(paths)) continue;
    const dir = dirname(config);
    const baseUrl = typeof options.baseUrl === 'string' ? options.baseUrl : '.';
    for (const [key, value] of Object.entries(paths))
      if (Array.isArray(value))
        aliases.push({
          dir,
          key,
          base: posix.join(dir, baseUrl),
          targets: value.filter(
            (target): target is string => typeof target === 'string',
          ),
        });
  }
  return aliases;
}

async function workspaceNames(top: string): Promise<string[]> {
  const manifest = await readJson(resolve(top, 'package.json'));
  const declared = isRecord(manifest) ? manifest.workspaces : undefined;
  const patterns = Array.isArray(declared)
    ? declared
    : isRecord(declared)
      ? declared.packages
      : undefined;
  if (!Array.isArray(patterns)) return [];
  const names = new Set<string>();
  for (const pattern of patterns) {
    if (typeof pattern !== 'string') continue;
    const glob = new Bun.Glob(`${pattern.replace(/\/+$/, '')}/package.json`);
    for await (const path of glob.scan({ cwd: top, onlyFiles: true })) {
      if (path.split('/').includes('node_modules')) continue;
      const json = await readJson(resolve(top, path));
      const name = isRecord(json) ? json.name : undefined;
      if (typeof name === 'string' && name.length > 0) names.add(name);
    }
  }
  return [...names];
}

async function readJson(path: string): Promise<unknown> {
  try {
    return (await Bun.file(path).json()) as unknown;
  } catch {
    return undefined;
  }
}

interface Alias {
  /** The folder of the tsconfig file; its files use the alias. */
  readonly dir: string;
  readonly key: string;
  /** The folder the targets are relative to. */
  readonly base: string;
  readonly targets: readonly string[];
}
