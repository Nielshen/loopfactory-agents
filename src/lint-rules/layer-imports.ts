/**
 * `loopfactory/layer-imports` (spec 3.5): a file belongs to the layer named
 * by its first directory under the source root, and an option maps each layer
 * to the layers it must not import. A second option maps workspace packages
 * to layers. Relative specifiers are resolved, so a library in relative mode
 * cannot step around the rule.
 */
import { dirname, relative, resolve } from 'node:path';
import type { StringLiteral } from 'oxc-parser';
import { isInside, posix, sourceRoot, specifierVisitor } from './ast.ts';
import type { Rule, RuleContext } from './rule.ts';

export const layerImports: Rule = {
  meta: {
    type: 'problem',
    docs: {
      description: 'A layer does not import the layers it must not know.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          layers: {
            type: 'object',
            additionalProperties: { type: 'array', items: { type: 'string' } },
          },
          packages: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
        },
        required: ['layers'],
        additionalProperties: false,
      },
    ],
  },
  create: (context) => {
    const options = readOptions(context.options);
    const root = sourceRoot(context.filename);
    if (root === undefined) return {};
    const from = firstSegment(posix(relative(root, context.filename)));
    const forbidden = from === undefined ? undefined : options.layers.get(from);
    if (from === undefined || forbidden === undefined) return {};
    return specifierVisitor((literal) => {
      const target = targetLayer(context, root, options, literal);
      if (target === undefined || !forbidden.includes(target)) return;
      context.report({
        node: literal,
        message: `Layer \`${from}\` may not import layer \`${target}\`. ${sharedAdvice(options, from, target)}`,
      });
    });
  },
};

function targetLayer(
  context: RuleContext,
  root: string,
  options: Options,
  literal: StringLiteral,
): string | undefined {
  const specifier = literal.value;
  if (specifier.startsWith('.')) {
    const target = resolve(dirname(context.filename), specifier);
    if (!isInside(target, root)) return undefined;
    const layer = firstSegment(posix(relative(root, target)));
    return layer !== undefined && options.layers.has(layer) ? layer : undefined;
  }
  const segments = specifier.split('/');
  const first = segments[0] ?? '';
  if (options.layers.has(first)) return first;
  const packageName = first.startsWith('@')
    ? segments.slice(0, 2).join('/')
    : first;
  return options.packages.get(packageName);
}

/** Where shared code belongs: the layers both sides may import. */
function sharedAdvice(options: Options, from: string, target: string): string {
  const shared = [...options.layers.keys()].filter(
    (layer) =>
      layer !== from &&
      layer !== target &&
      !(options.layers.get(from) ?? []).includes(layer) &&
      !(options.layers.get(target) ?? []).includes(layer),
  );
  return shared.length === 0
    ? 'Code both need belongs in a layer both may import.'
    : `Code both need belongs in ${shared.map((layer) => `\`${layer}\``).join(' or ')}.`;
}

/** The first directory of a path, when the path has one. */
function firstSegment(path: string): string | undefined {
  const slash = path.indexOf('/');
  return slash === -1 ? undefined : path.slice(0, slash);
}

function readOptions(options: readonly unknown[]): Options {
  const first = options[0];
  const record = typeof first === 'object' && first !== null ? first : {};
  const layers = new Map<string, string[]>();
  if (
    'layers' in record &&
    typeof record.layers === 'object' &&
    record.layers !== null
  )
    for (const [layer, banned] of Object.entries(record.layers))
      layers.set(layer, Array.isArray(banned) ? banned.map(String) : []);
  const packages = new Map<string, string>();
  if (
    'packages' in record &&
    typeof record.packages === 'object' &&
    record.packages !== null
  )
    for (const [name, layer] of Object.entries(record.packages))
      packages.set(name, String(layer));
  return { layers, packages };
}

interface Options {
  readonly layers: ReadonlyMap<string, readonly string[]>;
  readonly packages: ReadonlyMap<string, string>;
}
