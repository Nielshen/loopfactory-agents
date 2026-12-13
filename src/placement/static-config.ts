/**
 * Another repo's `harness.config.ts`, read without running it. Placement
 * looks at every repo beside the current one, and any of them may be a
 * clone of foreign code, so its config is parsed, never imported: only
 * string, number and boolean literals, template strings without
 * expressions, objects, arrays, `satisfies`/`as` and the calls
 * `defineConfig(...)`, `project(...)` and `shape(...)` are read. Anything
 * else (a variable, a spread, another call) reads as `UNKNOWN`, which no
 * fact accepts.
 */
import { parseSync } from 'oxc-parser';
import { isRecord } from '../check/shared.ts';

/** A value the reader does not evaluate. */
export const UNKNOWN = Symbol('unknown');

/** The default export as plain data; undefined when it is not an object or does not parse. */
export function staticConfig(
  source: string,
): Record<string, unknown> | undefined {
  const { program, errors } = parseSync('harness.config.ts', source);
  if (errors.length > 0) return undefined;
  const exported = program.body.find(
    (statement) => statement.type === 'ExportDefaultDeclaration',
  );
  const value =
    exported === undefined ? undefined : literal(exported.declaration);
  return isRecord(value) ? value : undefined;
}

const NODES: Readonly<
  Record<string, (node: Readonly<Record<string, unknown>>) => unknown>
> = {
  Literal: (node) =>
    typeof node.value === 'string' ||
    typeof node.value === 'number' ||
    typeof node.value === 'boolean'
      ? node.value
      : UNKNOWN,
  TemplateLiteral: (node) => template(node),
  ObjectExpression: (node) => object(node),
  ArrayExpression: (node) =>
    Array.isArray(node.elements) ? node.elements.map(literal) : UNKNOWN,
  TSSatisfiesExpression: (node) => literal(node.expression),
  TSAsExpression: (node) => literal(node.expression),
  ParenthesizedExpression: (node) => literal(node.expression),
  CallExpression: (node) => call(node),
};

function template(node: Readonly<Record<string, unknown>>): unknown {
  if (
    !Array.isArray(node.expressions) ||
    node.expressions.length > 0 ||
    !Array.isArray(node.quasis)
  )
    return UNKNOWN;
  const parts = node.quasis.map((quasi: unknown) =>
    isRecord(quasi) && isRecord(quasi.value) ? quasi.value.cooked : undefined,
  );
  return parts.every((part) => typeof part === 'string')
    ? parts.join('')
    : UNKNOWN;
}

function object(node: Readonly<Record<string, unknown>>): unknown {
  if (!Array.isArray(node.properties)) return UNKNOWN;
  const result: Record<string, unknown> = {};
  for (const property of node.properties) {
    const key = propertyKey(property);
    if (key === undefined || !isRecord(property)) return UNKNOWN;
    result[key] = literal(property.value);
  }
  return result;
}

function propertyKey(property: unknown): string | undefined {
  if (
    !isRecord(property) ||
    property.type !== 'Property' ||
    property.computed === true ||
    property.method === true ||
    property.shorthand === true ||
    !isRecord(property.key)
  )
    return undefined;
  const { key } = property;
  if (key.type === 'Identifier' && typeof key.name === 'string')
    return key.name;
  return key.type === 'Literal' && typeof key.value === 'string'
    ? key.value
    : undefined;
}

/** `defineConfig(x)` is `x`; `shape('n')` and `project('n', shape, { path })` are their data. */
function call(node: Readonly<Record<string, unknown>>): unknown {
  const callee = isRecord(node.callee) ? node.callee : {};
  const args = Array.isArray(node.arguments) ? node.arguments.map(literal) : [];
  if (callee.type !== 'Identifier') return UNKNOWN;
  if (callee.name === 'defineConfig' && args.length === 1) return args[0];
  if (callee.name === 'shape' && typeof args[0] === 'string')
    return { shapeName: args[0] };
  if (callee.name !== 'project') return UNKNOWN;
  const [name, shaped, options = {}] = args;
  const path = isRecord(options) ? (options.path ?? '.') : UNKNOWN;
  if (
    typeof name !== 'string' ||
    !isRecord(shaped) ||
    typeof shaped.shapeName !== 'string' ||
    typeof path !== 'string'
  )
    return UNKNOWN;
  return { name, shape: shaped.shapeName, path, stages: {} };
}

function literal(node: unknown): unknown {
  if (!isRecord(node) || typeof node.type !== 'string') return UNKNOWN;
  const read = NODES[node.type];
  return read === undefined ? UNKNOWN : read(node);
}
