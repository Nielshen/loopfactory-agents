/**
 * The shared knip config, `@nielshen/loopfactory/knip` (docs/plan/coding-standards.md, section 4.2). A product's
 * `knip.config.ts` passes its entry points; from build step 7 on they come
 * from `harness.config.ts`.
 */
import type { KnipConfiguration } from 'knip';

/** The base config: the given entry points, every TypeScript file as the project. */
export function base(options: KnipOptions): KnipConfiguration {
  return {
    entry: [...options.entry],
    project: [...(options.project ?? ['**/*.{ts,tsx}'])],
    ignore: [...(options.ignore ?? [])],
  };
}

interface KnipOptions {
  /** Files that are used from outside: CLIs, package exports, configs a tool loads. */
  readonly entry: readonly string[];
  readonly project?: readonly string[];
  /** Files knip skips, such as test fixtures. */
  readonly ignore?: readonly string[];
}
