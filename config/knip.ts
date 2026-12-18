/**
 * The shared knip config, `@nielshen/loopfactory/knip` (docs/plan/coding-standards.md, section 4.2). A product's
 * `knip.config.ts` passes its entry points; from build step 7 on they come
 * from `harness.config.ts`.
 */
import type { KnipConfiguration } from 'knip';

/**
 * The base config: the given entry points, every TypeScript file as the
 * project. With `workspaces` (nested Bun projects, such as a wasm app's
 * `web/`), each gets the entry points under its directory and its own
 * project, and the root keeps the rest.
 */
export function base(options: KnipOptions): KnipConfiguration {
  const project = [...(options.project ?? ['**/*.{ts,tsx}'])];
  const ignore = [...(options.ignore ?? [])];
  const nested = options.workspaces ?? [];
  if (nested.length === 0)
    return { entry: [...options.entry], project, ignore };
  const inside = (entry: string, dir: string): boolean =>
    entry.startsWith(`${dir}/`);
  return {
    ignore,
    workspaces: {
      '.': {
        entry: options.entry.filter(
          (entry) => !nested.some((dir) => inside(entry, dir)),
        ),
        project,
      },
      ...Object.fromEntries(
        nested.map((dir) => [
          dir,
          {
            entry: options.entry
              .filter((entry) => inside(entry, dir))
              .map((entry) => entry.slice(dir.length + 1)),
            project,
          },
        ]),
      ),
    },
  };
}

interface KnipOptions {
  /** Files that are used from outside: CLIs, package exports, configs a tool loads. */
  readonly entry: readonly string[];
  readonly project?: readonly string[];
  /** Files knip skips, such as test fixtures. */
  readonly ignore?: readonly string[];
  /** Repo-relative directories of nested Bun workspaces (`workspaceDirs` of `./shape`). */
  readonly workspaces?: readonly string[];
}
