/**
 * `check --skip-unaffected` (the reusable CI check passes it on a pull
 * request): the test files of the `check.testInputs` groups in
 * `harness.config.ts` that nothing they depend on touched since the base.
 *
 * A test file of a group runs when
 *
 * - a root config file changed (`package.json`, the lockfile, a
 *   `tsconfig*.json`, `bunfig.toml`, a `*.config.ts`);
 * - a changed or deleted file matches one of the group's `paths` or `tests`;
 * - it imports, at any depth, a changed module (`src/import-graph.ts`); a
 *   file that imports by a computed name counts as importing every module;
 * - or any module other than a test was deleted (its importers at the base
 *   are gone from the graph).
 *
 * Every other test file of a group is skipped; a test file outside every
 * group always runs. The full check, on `main` and locally, skips nothing.
 * What still escapes: a file a test reads by path that its group does not
 * list.
 */
import { ROOT_CONFIG, TEST_FILE, changedFiles } from '../affected.ts';
import type { Change, GraphView } from '../affected.ts';
import type { TestInputs } from '../harness-config.ts';
import { MODULE_FILE, buildImportGraph } from '../import-graph.ts';
import { baseCommit } from './shared.ts';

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
  return planSkips(change, groups, await buildImportGraph(root));
}

/** Pure: the grouped test files that `change` cannot affect. */
export function planSkips(
  change: Change,
  groups: readonly TestInputs[],
  graph: GraphView,
): string[] {
  const changed = [...change.files, ...change.deleted];
  if (changed.some((file) => ROOT_CONFIG.test(file))) return [];
  if (
    change.deleted.some(
      (file) => MODULE_FILE.test(file) && !TEST_FILE.test(file),
    )
  )
    return [];
  const modules = change.files.filter((file) => MODULE_FILE.test(file));
  const targets = modules.length === 0 ? [] : [...modules, ...graph.opaque];
  const affected = new Set(graph.dependentsOf(targets));
  const matches = (patterns: readonly string[], file: string): boolean =>
    patterns.some((pattern) => new Bun.Glob(pattern).match(file));
  const touched = groups.map((group) =>
    changed.some((file) => matches([...group.tests, ...group.paths], file)),
  );
  // Skipped: in a group, in no touched group, and no changed module below it.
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

/** A path with a glob character cannot be passed as an ignore pattern as is: it runs. */
const GLOB_SPECIAL = /[*?[\]{}!\\]/;
