/**
 * The import graph of a repo, read from source: every tracked and untracked
 * (not ignored) TypeScript or JavaScript file's static imports, re-exports,
 * `import x = require('…')` and literal dynamic imports, parsed with
 * oxc-parser and resolved with
 * Bun's resolver, so workspace packages lead to their source through the
 * `node_modules` links. Only files inside the repo count. Built fresh on
 * every call, so it is never stale.
 */
import { realpathSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { parseSync } from 'oxc-parser';
import { isRecord, repoFiles } from './check/shared.ts';

export const MODULE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const UNRESOLVED = Symbol('unresolved');

/** The graph of the repo at `root` (its top level); paths are repo-relative. */
export async function buildImportGraph(root: string): Promise<ImportGraph> {
  const files = (await repoFiles(root)).filter((file) =>
    MODULE_FILE.test(file),
  );
  const top = realpathSync(root);
  const importers = new Map<string, Set<string>>();
  const opaque: string[] = [];
  const unresolved: UnresolvedImport[] = [];
  for (const file of files) {
    const absolute = join(top, file);
    const requests = moduleRequests(file, await Bun.file(absolute).text());
    if (requests.opaque) opaque.push(file);
    for (const specifier of requests.specifiers) {
      const target = resolveInside(specifier, absolute, top);
      if (target === UNRESOLVED) unresolved.push({ file, specifier });
      if (typeof target !== 'string' || target === file) continue;
      const set = importers.get(target) ?? new Set<string>();
      set.add(file);
      importers.set(target, set);
    }
  }
  return {
    files,
    opaque,
    unresolved,
    importersOf: (targets) => {
      const found = new Set<string>();
      for (const target of targets)
        for (const importer of importers.get(target) ?? []) found.add(importer);
      return [...found].toSorted();
    },
    dependentsOf: (targets) => {
      const seen = new Set<string>(targets);
      const queue = [...targets];
      for (let next = queue.shift(); next !== undefined; next = queue.shift())
        for (const importer of importers.get(next) ?? [])
          if (!seen.has(importer)) {
            seen.add(importer);
            queue.push(importer);
          }
      return [...seen].toSorted();
    },
  };
}

/**
 * The module specifiers a file names (imports, re-exports, `import('…')`),
 * and whether it also imports by a computed name, which no graph can follow.
 */
export function moduleRequests(file: string, text: string): ModuleRequests {
  const { module, program } = parseSync(file, text);
  let opaque = false;
  const found = [
    ...module.staticImports.map((entry) => entry.moduleRequest.value),
    ...module.staticExports.flatMap((entry) =>
      entry.entries.flatMap((exported) =>
        exported.moduleRequest === null ? [] : [exported.moduleRequest.value],
      ),
    ),
    ...module.dynamicImports.flatMap((entry) => {
      const literal = /^(['"`])([^'"`$]+)\1$/.exec(
        text.slice(entry.moduleRequest.start, entry.moduleRequest.end),
      );
      if (literal?.[2] !== undefined) return [literal[2]];
      opaque = true;
      return [];
    }),
    ...program.body.flatMap((statement) => {
      const specifier = requireSpecifier(
        statement.type === 'ExportNamedDeclaration'
          ? statement.declaration
          : statement,
      );
      return specifier === undefined ? [] : [specifier];
    }),
  ];
  return { specifiers: [...new Set(found)], opaque };
}

/** The literal of `import x = require('…')`; undefined for anything else. */
function requireSpecifier(node: unknown): string | undefined {
  if (!isRecord(node) || node.type !== 'TSImportEqualsDeclaration')
    return undefined;
  const reference = node.moduleReference;
  if (!isRecord(reference) || reference.type !== 'TSExternalModuleReference')
    return undefined;
  const expression = reference.expression;
  return isRecord(expression) && typeof expression.value === 'string'
    ? expression.value
    : undefined;
}

/**
 * The repo-relative file a specifier resolves to; undefined when it
 * resolves outside the repo or into `node_modules`, `UNRESOLVED` when it
 * does not resolve at all.
 */
function resolveInside(
  specifier: string,
  from: string,
  top: string,
): string | typeof UNRESOLVED | undefined {
  let found: string;
  try {
    found = Bun.resolveSync(specifier, dirname(from));
  } catch {
    return UNRESOLVED;
  }
  let resolved: string;
  try {
    resolved = realpathSync(found);
  } catch {
    // A builtin such as `node:path`: no file, nothing in the repo.
    return undefined;
  }
  const path = relative(top, resolved);
  if (path.startsWith(`..${sep}`) || path.split(sep).includes('node_modules'))
    return undefined;
  return path.split(sep).join('/');
}

export interface ImportGraph {
  /** Every module file of the repo. */
  readonly files: readonly string[];
  /** Files with an import by a computed name (`import(name)`). */
  readonly opaque: readonly string[];
  /** Specifiers that resolve nowhere: a deleted module, an unlinked package. */
  readonly unresolved: readonly UnresolvedImport[];
  /** The files that import one of `targets` directly. */
  readonly importersOf: (targets: readonly string[]) => string[];
  /** `targets` and every file that imports one of them, at any depth. */
  readonly dependentsOf: (targets: readonly string[]) => string[];
}

export interface UnresolvedImport {
  readonly file: string;
  readonly specifier: string;
}

interface ModuleRequests {
  readonly specifiers: readonly string[];
  readonly opaque: boolean;
}
