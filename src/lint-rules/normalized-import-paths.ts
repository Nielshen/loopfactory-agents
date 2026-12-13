/**
 * `loopfactory/normalized-import-paths` (spec 3.10): a relative specifier is
 * written in its shortest form. `.` and `..` segments are resolved, a
 * trailing slash is dropped, a sibling path keeps its leading `./`.
 */
import { dirname, posix as path, resolve } from 'node:path';
import {
  isDirectoryIndex,
  isModuleFile,
  rewriteSpecifier,
  specifierVisitor,
} from './ast.ts';
import type { Rule } from './rule.ts';

export const normalizedImportPaths: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Relative module specifiers are written in their shortest form.',
    },
    fixable: 'code',
    schema: [],
  },
  create: (context) =>
    specifierVisitor((literal) => {
      const shortest = shortestSpecifier(literal.value);
      if (shortest === undefined || shortest === literal.value) return;
      const target = resolve(dirname(context.filename), shortest);
      if (
        literal.value.endsWith('/') &&
        isModuleFile(target) &&
        isDirectoryIndex(target)
      ) {
        context.report({
          node: literal,
          message: `Both '${shortest}' and its directory index exist, so the trailing slash matters: import the index file by name.`,
        });
        return;
      }
      context.report({
        node: literal,
        message: `Write the specifier as '${shortest}'.`,
        fix: rewriteSpecifier(context, literal, shortest),
      });
    }),
};

/** The shortest form of a relative specifier; `undefined` for any other. */
function shortestSpecifier(specifier: string): string | undefined {
  if (!/^\.\.?(?:\/|$)/.test(specifier)) return undefined;
  let normalized = path.normalize(specifier);
  if (normalized.length > 1 && normalized.endsWith('/'))
    normalized = normalized.slice(0, -1);
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../'))
    return normalized;
  return `./${normalized}`;
}
