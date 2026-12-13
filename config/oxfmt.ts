/**
 * The shared oxfmt config, `@nielshen/loopfactory/oxfmt` (docs/plan/coding-standards.md, section 4.2). A product's
 * whole formatter file:
 *
 *   import { base } from '@nielshen/loopfactory/oxfmt';
 *
 *   export default base({ sourceRoot: 'src' });
 *
 * Import order (spec 3.3) is the formatter's job: built-ins, external
 * packages, parent, sibling, index, other paths, and last the project-internal
 * imports, with no blank line between them. A specifier is project-internal
 * when its first segment is a top-level directory of the source root; that
 * list is read from the filesystem.
 */
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OxfmtConfig } from 'oxfmt';
import { IGNORE_PATTERNS } from './oxlint.ts';

/**
 * Markdown is not formatted: remark and the OKF rules check the docs, and
 * aligned tables would turn every table edit into a diff of the whole table.
 */
const MARKDOWN = ['**/*.md'];

/** The base config; `sourceRoot` makes its top-level directories project-internal. */
export function base(options: FormatOptions = {}): OxfmtConfig {
  return {
    endOfLine: 'lf',
    insertFinalNewline: true,
    useTabs: false,
    tabWidth: 2,
    printWidth: 80,
    singleQuote: true,
    proseWrap: 'preserve',
    ignorePatterns: [
      ...IGNORE_PATTERNS,
      ...MARKDOWN,
      ...(options.ignore ?? []),
    ],
    sortPackageJson: true,
    sortImports: {
      groups: [
        'builtin',
        'external',
        'parent',
        'sibling',
        'index',
        'unknown',
        'internal',
      ],
      internalPattern: internalPrefixes(options.sourceRoot),
      newlinesBetween: false,
      ignoreCase: true,
    },
  };
}

interface FormatOptions {
  /** The workspace's source root, for absolute imports; leave out in relative mode. */
  readonly sourceRoot?: string;
  /** Paths to skip beside the shared ignore list, such as test fixtures. */
  readonly ignore?: readonly string[];
}

/** `<dir>/` for every top-level directory of the source root. */
export function internalPrefixes(sourceRoot: string | undefined): string[] {
  if (sourceRoot === undefined) {
    return [];
  }
  return readdirSync(resolve(sourceRoot), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${entry.name}/`)
    .toSorted();
}
