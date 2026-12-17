/**
 * `check --skip-unaffected` (the reusable CI check passes it on a pull
 * request): the test files of the `check.testInputs` groups in
 * `harness.config.ts` that nothing they depend on touched since the base.
 *
 * A test file of a group runs when
 *
 * - a root config file changed (`package.json`, the lockfile, a
 *   `tsconfig*.json`, `bunfig.toml`, a `*.config.ts`), or a `test.preload`
 *   file of `bunfig.toml` or anything it imports;
 * - a changed or deleted file matches one of the group's `paths` or `tests`;
 * - it imports, at any depth, a changed file (`src/import-graph.ts`): a
 *   module, a JSON file, any asset an import names. A file that imports by a
 *   computed name counts as importing every file, and a file with an import
 *   that resolves nowhere (a deleted target) counts as changed;
 * - or any module other than a test was deleted (its importers at the base
 *   are gone from the graph).
 *
 * Every other test file of a group is skipped; a test file outside every
 * group always runs. A changed symlink or submodule counts as a changed
 * path; a diff git cannot make, or one with no change at all, skips nothing. The full check, on `main` and locally, skips nothing.
 * What still escapes: a file a test reads by path that its group does not
 * list.
 */
import { ROOT_CONFIG, TEST_FILE, changedFiles } from '../affected.ts';
import type { Change, GraphView } from '../affected.ts';
import type { TestInputs } from '../harness-config.ts';
import { MODULE_FILE, buildImportGraph } from '../import-graph.ts';
import { baseCommit, isRecord } from './shared.ts';

/** The test files `--skip-unaffected` leaves out, sorted; throws without a base. */
export async function unaffectedTests(
  root: string,
  groups: readonly TestInputs[],
  env: Record<string, string | undefined>,
): Promise<string[]> {
  if (groups.length === 0) return [];
  const base = await baseCommit(root, env);
  if (base === undefined)
    throw new Error('no base to compare with: every test runs');
  const change = await changedFiles(root, base, env);
  const { preload } = await bunfigTest(root);
  return planSkips(change, groups, await buildImportGraph(root), preload);
}

/** Pure: the grouped test files that `change` cannot affect. */
export function planSkips(
  change: Change,
  groups: readonly TestInputs[],
  graph: SkipGraph,
  preload: readonly string[] = [],
): string[] {
  const changed = [...change.files, ...change.deleted, ...(change.other ?? [])];
  // A pull request with no change at all is a fault upstream: skip nothing.
  if (changed.length === 0) return [];
  if (changed.some((file) => ROOT_CONFIG.test(file))) return [];
  if (
    change.deleted.some(
      (file) => MODULE_FILE.test(file) && !TEST_FILE.test(file),
    )
  )
    return [];
  const targets = [
    ...changed,
    ...graph.opaque,
    ...graph.unresolved.map((entry) => entry.file),
  ];
  const affected = new Set(graph.dependentsOf(targets));
  const preloads = preload.map((file) => file.replace(/^\.\//, ''));
  if (preloads.some((file) => affected.has(file))) return [];
  return graphTests(graph, groups, changed, affected);
}

/** The grouped test files in no touched group and not in `affected`. */
function graphTests(
  graph: SkipGraph,
  groups: readonly TestInputs[],
  changed: readonly string[],
  affected: ReadonlySet<string>,
): string[] {
  const matches = (patterns: readonly string[], file: string): boolean =>
    patterns.some((pattern) => new Bun.Glob(pattern).match(file));
  const touched = groups.map((group) =>
    changed.some((file) => matches([...group.tests, ...group.paths], file)),
  );
  return graph.files
    .filter((file) => {
      if (!TEST_FILE.test(file) || affected.has(file)) return false;
      if (GLOB_SPECIAL.test(file)) return false;
      const own = groups.flatMap((group, index) =>
        matches(group.tests, file) ? [index] : [],
      );
      return own.length > 0 && own.every((index) => touched[index] !== true);
    })
    .toSorted();
}

/**
 * The `[test]` table of `bunfig.toml` that `check` needs: `preload` and
 * `pathIgnorePatterns` (which a pattern on the command line replaces).
 */
export async function bunfigTest(
  root: string,
): Promise<{ preload: string[]; pathIgnorePatterns: string[] }> {
  const file = Bun.file(`${root}/bunfig.toml`);
  if (!(await file.exists())) return { preload: [], pathIgnorePatterns: [] };
  const config: unknown = Bun.TOML.parse(await file.text());
  const test = isRecord(config) ? config.test : undefined;
  const list = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : Array.isArray(value)
        ? value.filter((item) => typeof item === 'string')
        : [];
  return {
    preload: list(isRecord(test) ? test.preload : undefined),
    pathIgnorePatterns: list(
      isRecord(test) ? test.pathIgnorePatterns : undefined,
    ),
  };
}

/** What `planSkips` needs of the import graph. */
export interface SkipGraph extends GraphView {
  /** Imports that resolve nowhere: their file counts as changed. */
  readonly unresolved: readonly { readonly file: string }[];
}

/** A path with a glob character cannot be passed as an ignore pattern as is: it runs. */
const GLOB_SPECIAL = /[*?[\]{}!\\]/;
