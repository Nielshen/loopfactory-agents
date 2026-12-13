/**
 * `loopfactory/identifier-case` (spec 3.13): each kind of declaration has a
 * naming format. A small, selector-based naming rule: entries with a selector,
 * formats, optional modifiers and an optional allowance for one leading
 * underscore. The most specific matching entry wins; unknown options are
 * rejected by the schema.
 */
import type { Node } from 'oxc-parser';
import { declaredType, keyName } from './ast.ts';
import type { Rule, RuleContext, Visitor } from './rule.ts';

const KINDS = [
  'variable',
  'function',
  'parameter',
  'parameterProperty',
  'classicAccessor',
  'autoAccessor',
  'classMethod',
  'objectLiteralMethod',
  'typeMethod',
  'classProperty',
  'objectLiteralProperty',
  'typeProperty',
  'class',
  'interface',
  'typeAlias',
  'typeParameter',
  'import',
] as const;

/** Groups by rank: method and property (2) before the other groups (1) before default (0). */
const GROUPS: Readonly<
  Record<string, { rank: number; kinds: readonly Kind[] }>
> = {
  default: { rank: 0, kinds: KINDS },
  variableLike: { rank: 1, kinds: ['variable', 'function', 'parameter'] },
  memberLike: {
    rank: 1,
    kinds: [
      'parameterProperty',
      'classicAccessor',
      'autoAccessor',
      'classMethod',
      'objectLiteralMethod',
      'typeMethod',
      'classProperty',
      'objectLiteralProperty',
      'typeProperty',
    ],
  },
  typeLike: {
    rank: 1,
    kinds: ['class', 'interface', 'typeAlias', 'typeParameter'],
  },
  accessor: { rank: 1, kinds: ['classicAccessor', 'autoAccessor'] },
  method: {
    rank: 2,
    kinds: ['classMethod', 'objectLiteralMethod', 'typeMethod'],
  },
  property: {
    rank: 2,
    kinds: ['classProperty', 'objectLiteralProperty', 'typeProperty'],
  },
};
const KIND_RANK = 3;

const FORMATS: Readonly<Record<Format, (name: string) => boolean>> = {
  camelCase: (name) => /^[a-z][a-zA-Z0-9]*$/.test(name),
  strictCamelCase: (name) =>
    /^[a-z][a-zA-Z0-9]*$/.test(name) && !/[A-Z]{2}/.test(name),
  PascalCase: (name) => /^[A-Z][a-zA-Z0-9]*$/.test(name),
  StrictPascalCase: (name) =>
    /^[A-Z][a-zA-Z0-9]*$/.test(name) && !/[A-Z]{2}/.test(name),
  UPPER_CASE: (name) => /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/.test(name),
};

const MODIFIERS = ['private', 'protected', 'public', '#private'] as const;

/** The default convention of spec 3.13. */
export const DEFAULT_CONVENTION: readonly Entry[] = [
  { selector: 'default', format: ['camelCase'] },
  {
    selector: 'variable',
    format: ['camelCase', 'UPPER_CASE'],
    leadingUnderscore: 'allow',
  },
  { selector: 'parameter', format: ['camelCase'], leadingUnderscore: 'allow' },
  { selector: 'function', format: ['camelCase', 'PascalCase'] },
  { selector: 'import', format: ['camelCase', 'PascalCase'] },
  { selector: 'typeLike', format: ['PascalCase'] },
  { selector: ['objectLiteralProperty', 'objectLiteralMethod'], format: [] },
];

const SELECTOR_NAMES = [...KINDS, ...Object.keys(GROUPS)];

export const identifierCase: Rule = {
  meta: {
    type: 'suggestion',
    docs: {
      description: 'Each kind of declaration follows its naming format.',
    },
    schema: [
      {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            selector: {
              anyOf: [
                { enum: SELECTOR_NAMES },
                { type: 'array', items: { enum: SELECTOR_NAMES } },
              ],
            },
            format: { type: 'array', items: { enum: Object.keys(FORMATS) } },
            modifiers: { type: 'array', items: { enum: MODIFIERS } },
            leadingUnderscore: { enum: ['allow', 'forbid'] },
          },
          required: ['selector', 'format'],
          additionalProperties: false,
        },
      },
    ],
  },
  create: (context) => {
    const entries = readEntries(context.options);
    const typeNames = new Set<string>();
    const check = (
      name: Node,
      kind: Kind,
      modifiers: readonly Modifier[] = [],
    ): void => {
      checkName(context, entries, name, kind, modifiers, typeNames);
    };
    return {
      ...declarationVisitor(check),
      Program: (node) => {
        if (node.type !== 'Program') return;
        for (const statement of node.body) {
          const declared = declaredType(statement);
          if (declared !== undefined) typeNames.add(declared.id.name);
        }
      },
    };
  },
};

function declarationVisitor(check: Check): Visitor {
  const bindings = (pattern: Node | null, kind: Kind): void => {
    for (const binding of bindingNames(pattern)) check(binding, kind);
  };
  const functionLike = (node: Node): void => {
    if (!('params' in node) || !Array.isArray(node.params)) return;
    for (const param of node.params as Node[])
      if (param.type === 'TSParameterProperty')
        for (const binding of bindingNames(param.parameter))
          check(binding, 'parameterProperty', [
            accessibility(param.accessibility, false),
          ]);
      else bindings(param, 'parameter');
  };
  const functionNode = (node: Node): void => {
    if (
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'TSDeclareFunction') &&
      node.id !== null
    )
      check(node.id, 'function');
    functionLike(node);
  };
  return {
    VariableDeclarator: (node) => {
      if (node.type === 'VariableDeclarator') bindings(node.id, 'variable');
    },
    CatchClause: (node) => {
      if (node.type === 'CatchClause' && node.param !== null)
        bindings(node.param, 'parameter');
    },
    FunctionDeclaration: functionNode,
    FunctionExpression: functionNode,
    TSDeclareFunction: functionNode,
    ArrowFunctionExpression: functionLike,
    TSEmptyBodyFunctionExpression: functionLike,
    TSFunctionType: functionLike,
    TSCallSignatureDeclaration: functionLike,
    TSConstructSignatureDeclaration: functionLike,
    TSConstructorType: functionLike,
    TSMethodSignature: (node) => {
      if (node.type !== 'TSMethodSignature') return;
      functionLike(node);
      if (node.computed) return;
      check(
        node.key,
        node.kind === 'method' ? 'typeMethod' : 'classicAccessor',
      );
    },
    ClassDeclaration: (node) => {
      if (node.type === 'ClassDeclaration' && node.id !== null)
        check(node.id, 'class');
    },
    ClassExpression: (node) => {
      if (node.type === 'ClassExpression' && node.id !== null)
        check(node.id, 'class');
    },
    'MethodDefinition, TSAbstractMethodDefinition': (node) => {
      if (
        (node.type !== 'MethodDefinition' &&
          node.type !== 'TSAbstractMethodDefinition') ||
        node.computed ||
        node.kind === 'constructor'
      )
        return;
      const kind = node.kind === 'method' ? 'classMethod' : 'classicAccessor';
      check(node.key, kind, [memberAccess(node.key, node.accessibility)]);
    },
    'PropertyDefinition, TSAbstractPropertyDefinition': (node) => {
      if (
        (node.type !== 'PropertyDefinition' &&
          node.type !== 'TSAbstractPropertyDefinition') ||
        node.computed
      )
        return;
      const holdsFunction =
        node.value?.type === 'FunctionExpression' ||
        node.value?.type === 'ArrowFunctionExpression';
      check(node.key, holdsFunction ? 'classMethod' : 'classProperty', [
        memberAccess(node.key, node.accessibility),
      ]);
    },
    'AccessorProperty, TSAbstractAccessorProperty': (node) => {
      if (
        (node.type !== 'AccessorProperty' &&
          node.type !== 'TSAbstractAccessorProperty') ||
        node.computed
      )
        return;
      check(node.key, 'autoAccessor', [
        memberAccess(node.key, node.accessibility),
      ]);
    },
    ObjectExpression: (node) => {
      if (node.type !== 'ObjectExpression') return;
      for (const property of node.properties) {
        if (property.type !== 'Property' || property.computed) continue;
        const holdsFunction =
          property.method ||
          property.value.type === 'FunctionExpression' ||
          property.value.type === 'ArrowFunctionExpression';
        const kind =
          property.kind !== 'init' || holdsFunction
            ? 'objectLiteralMethod'
            : 'objectLiteralProperty';
        check(property.key, kind);
      }
    },
    TSPropertySignature: (node) => {
      if (node.type !== 'TSPropertySignature' || node.computed) return;
      const isFunction =
        node.typeAnnotation?.typeAnnotation.type === 'TSFunctionType';
      check(node.key, isFunction ? 'typeMethod' : 'typeProperty');
    },
    TSInterfaceDeclaration: (node) => {
      if (node.type === 'TSInterfaceDeclaration') check(node.id, 'interface');
    },
    TSTypeAliasDeclaration: (node) => {
      if (node.type === 'TSTypeAliasDeclaration') check(node.id, 'typeAlias');
    },
    TSTypeParameter: (node) => {
      if (node.type === 'TSTypeParameter') check(node.name, 'typeParameter');
    },
    'ImportDefaultSpecifier, ImportNamespaceSpecifier': (node) => {
      if (
        node.type === 'ImportDefaultSpecifier' ||
        node.type === 'ImportNamespaceSpecifier'
      )
        check(node.local, 'import');
    },
    ImportSpecifier: (node) => {
      if (
        node.type === 'ImportSpecifier' &&
        keyName(node.imported) === 'default'
      )
        check(node.local, 'import');
    },
  };
}

/** The binding identifiers of a pattern: destructuring, defaults and rest included. */
function bindingNames(pattern: Node | null): Node[] {
  if (pattern === null) return [];
  if (pattern.type === 'Identifier')
    return pattern.name === 'this' ? [] : [pattern];
  if (pattern.type === 'ObjectPattern')
    return pattern.properties.flatMap((property) =>
      bindingNames(
        property.type === 'RestElement' ? property.argument : property.value,
      ),
    );
  if (pattern.type === 'ArrayPattern')
    return pattern.elements.flatMap((element) => bindingNames(element));
  if (pattern.type === 'AssignmentPattern') return bindingNames(pattern.left);
  if (pattern.type === 'RestElement') return bindingNames(pattern.argument);
  return [];
}

function memberAccess(key: Node, written: string | null | undefined): Modifier {
  return accessibility(written, key.type === 'PrivateIdentifier');
}

function accessibility(
  written: string | null | undefined,
  hashPrivate: boolean,
): Modifier {
  if (hashPrivate) return '#private';
  if (written === 'private' || written === 'protected') return written;
  return 'public';
}

function checkName(
  context: RuleContext,
  entries: readonly Entry[],
  node: Node,
  kind: Kind,
  modifiers: readonly Modifier[],
  typeNames: ReadonlySet<string>,
): void {
  const written = spelledName(node);
  if (written === undefined) return;
  const entry = chooseEntry(entries, kind, modifiers);
  if (entry === undefined || entry.format.length === 0) return;
  const name =
    entry.leadingUnderscore === 'allow' && written.startsWith('_')
      ? written.slice(1)
      : written;
  if (name === '' || entry.format.some((format) => FORMATS[format](name)))
    return;
  if (
    kind === 'variable' &&
    typeNames.has(written) &&
    FORMATS.PascalCase(written)
  )
    return;
  context.report({
    node,
    message: `\`${written}\` (${kind}) must be ${entry.format.join(' or ')}.`,
  });
}

/** The name a declaration spells; a quoted key keeps its text, so a name that needs quotes fits no format. */
function spelledName(node: Node): string | undefined {
  if (node.type === 'Identifier' || node.type === 'PrivateIdentifier')
    return node.name;
  if (node.type === 'Literal') return String(node.value);
  return undefined;
}

/** The most specific entry: kind before group ranks, then more modifiers, then config order. */
function chooseEntry(
  entries: readonly Entry[],
  kind: Kind,
  modifiers: readonly Modifier[],
): Entry | undefined {
  let best: { entry: Entry; rank: number; required: number } | undefined;
  for (const entry of entries) {
    const required = entry.modifiers ?? [];
    if (!required.every((modifier) => modifiers.includes(modifier))) continue;
    const rank = selectorRank(entry.selector, kind);
    if (rank === undefined) continue;
    if (
      best === undefined ||
      rank > best.rank ||
      (rank === best.rank && required.length > best.required)
    )
      best = { entry, rank, required: required.length };
  }
  return best?.entry;
}

function selectorRank(
  selector: Selector | readonly Selector[],
  kind: Kind,
): number | undefined {
  const ranks = (typeof selector === 'string' ? [selector] : selector).flatMap(
    (name) => {
      if (name === kind) return [KIND_RANK];
      const group = GROUPS[name];
      return group?.kinds.includes(kind) === true ? [group.rank] : [];
    },
  );
  return ranks.length === 0 ? undefined : Math.max(...ranks);
}

function readEntries(options: readonly unknown[]): readonly Entry[] {
  const list = options[0];
  if (!Array.isArray(list)) return DEFAULT_CONVENTION;
  return list.filter(isEntry);
}

/** Oxlint has already checked the options against the schema. */
function isEntry(value: unknown): value is Entry {
  return (
    typeof value === 'object' &&
    value !== null &&
    'selector' in value &&
    'format' in value
  );
}

type Check = (name: Node, kind: Kind, modifiers?: readonly Modifier[]) => void;

/** One naming entry of the option list. */
export interface Entry {
  readonly selector: Selector | readonly Selector[];
  /** Allowed formats; an empty list switches checking off for the selector. */
  readonly format: readonly Format[];
  readonly modifiers?: readonly Modifier[];
  readonly leadingUnderscore?: 'allow' | 'forbid';
}

type Modifier = (typeof MODIFIERS)[number];
type Format =
  | 'camelCase'
  | 'strictCamelCase'
  | 'PascalCase'
  | 'StrictPascalCase'
  | 'UPPER_CASE';
type Selector =
  | Kind
  | 'default'
  | 'variableLike'
  | 'memberLike'
  | 'typeLike'
  | 'accessor'
  | 'method'
  | 'property';

type Kind = (typeof KINDS)[number];
