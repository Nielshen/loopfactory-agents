/**
 * `loopfactory/local-import-style` (spec 3.4): one way to import local
 * modules per workspace. `absolute`: from the source root (an application);
 * `relative`: by relative path (a library, which must work when consumed from
 * elsewhere).
 */
import { existsSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import type { StringLiteral } from 'oxc-parser';
import {
  isDirectoryIndex,
  isInside,
  isModuleFile,
  matchesAny,
  posix,
  rewriteSpecifier,
  sourceRoot,
  specifierVisitor,
} from './ast.ts';
import type { Rule, RuleContext } from './rule.ts';

export const localImportStyle: Rule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Local modules are imported in the workspace mode.' },
    fixable: 'code',
    schema: [
      {
        type: 'object',
        properties: {
          mode: { enum: ['absolute', 'relative'] },
          exempt: { type: 'array', items: { type: 'string' } },
        },
        required: ['mode'],
        additionalProperties: false,
      },
    ],
  },
  create: (context) => {
    const options = readOptions(context.options);
    const root = sourceRoot(context.filename);
    if (
      root === undefined ||
      matchesAny(context.filename, options.exempt, context.cwd)
    )
      return {};
    return specifierVisitor((literal) => {
      if (options.mode === 'absolute') checkAbsolute(context, root, literal);
      else checkRelative(context, root, literal);
    });
  },
};

function checkAbsolute(
  context: RuleContext,
  root: string,
  literal: StringLiteral,
): void {
  if (!literal.value.startsWith('.')) return;
  const target = resolve(dirname(context.filename), literal.value);
  if (!isInside(target, root)) {
    context.report({
      node: literal,
      message:
        'This relative import leaves the source root; move the module under it or exempt this file.',
    });
    return;
  }
  const specifier = posix(relative(root, target));
  context.report({
    node: literal,
    message: `Import local modules from the source root: '${specifier}'.`,
    fix: rewriteSpecifier(context, literal, specifier),
  });
}

function checkRelative(
  context: RuleContext,
  root: string,
  literal: StringLiteral,
): void {
  const specifier = literal.value;
  if (/^(?:\.|\/|@|node:)/.test(specifier)) return;
  const target = join(root, specifier);
  if (!isModuleFile(target) && !isDirectoryIndex(target)) return;
  let path = posix(relative(dirname(context.filename), target)) || '.';
  if (!path.startsWith('.')) path = `./${path}`;
  const first = specifier.split('/')[0] ?? specifier;
  if (isBuiltin(first) || isInstalled(dirname(context.filename), first)) {
    context.report({
      node: literal,
      message: `'${specifier}' names a local file and the package or built-in '${first}': rewrite it by hand as '${path}' or rename the directory.`,
    });
    return;
  }
  context.report({
    node: literal,
    message: `Import local modules by relative path: '${path}'.`,
    fix: rewriteSpecifier(context, literal, path),
  });
}

/** Whether a package of this name is installed in a `node_modules` up the tree. */
function isInstalled(directory: string, name: string): boolean {
  for (let current = directory; ; current = dirname(current)) {
    if (existsSync(join(current, 'node_modules', name))) return true;
    if (dirname(current) === current) return false;
  }
}

function readOptions(options: readonly unknown[]): Options {
  const first = options[0];
  const record = typeof first === 'object' && first !== null ? first : {};
  const mode =
    'mode' in record && record.mode === 'relative' ? 'relative' : 'absolute';
  const exempt =
    'exempt' in record && Array.isArray(record.exempt)
      ? record.exempt.filter((glob): glob is string => typeof glob === 'string')
      : [];
  return { mode, exempt };
}

interface Options {
  readonly mode: 'absolute' | 'relative';
  readonly exempt: readonly string[];
}
