/**
 * Shared helpers of the own rules (spec 3.16): walking the AST, the top-level
 * declarations of a file, module specifiers, the source root, globs and line
 * numbers. Everything here works on Oxlint's AST and on `oxc-parser`'s alike.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import type {
  Directive,
  Function as FunctionNode,
  IdentifierName,
  Node,
  Statement,
  StringLiteral,
  TSInterfaceDeclaration,
  TSTypeAliasDeclaration,
} from 'oxc-parser';
import type { Fix, Fixer, RuleContext, Visitor } from './rule.ts';

const SKIPPED_KEYS = new Set(['parent', 'range', 'loc', 'start', 'end']);

/** Test files: exempt from step-down for functions (spec 2.8, 3.2). */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

/** Calls `visit` for `node` and every node below it, depth first, in source order. */
export function walk(node: Node, visit: WalkVisit): void {
  walkFrom(node, undefined, '', visit);
}

function walkFrom(
  node: Node,
  parent: Node | undefined,
  key: string,
  visit: WalkVisit,
): void {
  if (visit(node, parent, key) === false) return;
  for (const [childKey, value] of Object.entries(node)) {
    if (SKIPPED_KEYS.has(childKey)) continue;
    if (Array.isArray(value)) {
      for (const item of value)
        if (isNode(item)) walkFrom(item, node, childKey, visit);
    } else if (isNode(value)) walkFrom(value, node, childKey, visit);
  }
}

function isNode(value: unknown): value is Node {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

/** The function declaration with a body that a top-level statement declares, if any. */
export function declaredFunction(
  statement: Directive | Statement,
): FunctionNode | undefined {
  const node = unwrapExport(statement);
  return node.type === 'FunctionDeclaration' &&
    node.body !== null &&
    node.id !== null
    ? node
    : undefined;
}

/** The default marker of a type test (spec 3.9): `Assert` plus a capital, a digit or nothing. */
const TYPE_TEST_MARKER = '^Assert(?:[A-Z0-9]|$)';

/** The `marker` option of the type-test rules as a regular expression. */
export function typeTestMarker(options: readonly unknown[]): RegExp {
  const first = options[0];
  if (
    typeof first === 'object' &&
    first !== null &&
    'marker' in first &&
    typeof first.marker === 'string'
  )
    return new RegExp(first.marker);
  return new RegExp(TYPE_TEST_MARKER);
}

/** The option schema of the type-test marker. */
export const MARKER_SCHEMA = {
  type: 'object',
  properties: { marker: { type: 'string' } },
  additionalProperties: false,
};

/** Whether a top-level statement is a type test: a type alias whose name matches `marker`. */
export function isTypeTest(
  statement: Directive | Statement,
  marker: RegExp,
): boolean {
  const declared = declaredType(statement);
  return (
    declared?.type === 'TSTypeAliasDeclaration' && marker.test(declared.id.name)
  );
}

/** The type alias or interface a top-level statement declares, if any. */
export function declaredType(
  statement: Directive | Statement,
): TSTypeAliasDeclaration | TSInterfaceDeclaration | undefined {
  const node = unwrapExport(statement);
  return node.type === 'TSTypeAliasDeclaration' ||
    node.type === 'TSInterfaceDeclaration'
    ? node
    : undefined;
}

/**
 * Whether a top-level statement is a function declaration with a body,
 * named or not (an anonymous `export default function` included).
 */
export function isFunctionDeclaration(statement: Node): boolean {
  const node = unwrapExport(statement);
  return node.type === 'FunctionDeclaration' && node.body !== null;
}

/** The declaration a top-level statement carries, through `export` and `export default`. */
export function unwrapExport(statement: Node): Node {
  if (
    (statement.type === 'ExportNamedDeclaration' ||
      statement.type === 'ExportDefaultDeclaration') &&
    statement.declaration !== null
  )
    return statement.declaration;
  return statement;
}

/** An expression without parentheses, optional chains and TypeScript wrappers (`as`, `satisfies`, `!`). */
export function unwrapExpression(node: Node): Node {
  let current = node;
  while (
    current.type === 'ParenthesizedExpression' ||
    current.type === 'ChainExpression' ||
    current.type === 'TSAsExpression' ||
    current.type === 'TSSatisfiesExpression' ||
    current.type === 'TSNonNullExpression' ||
    current.type === 'TSTypeAssertion'
  )
    current = current.expression;
  return current;
}

export function isTestFile(filename: string): boolean {
  return TEST_FILE.test(filename);
}

/**
 * One listener for every string-literal module specifier: static and dynamic
 * imports, re-export-all and named re-exports with a source.
 */
export function specifierVisitor(
  onSpecifier: (literal: StringLiteral) => void,
): Visitor {
  return {
    ImportDeclaration: (node) => {
      if (node.type === 'ImportDeclaration') onSpecifier(node.source);
    },
    ExportAllDeclaration: (node) => {
      if (node.type === 'ExportAllDeclaration') onSpecifier(node.source);
    },
    ExportNamedDeclaration: (node) => {
      if (node.type === 'ExportNamedDeclaration' && node.source !== null)
        onSpecifier(node.source);
    },
    ImportExpression: (node) => {
      if (
        node.type === 'ImportExpression' &&
        node.source.type === 'Literal' &&
        typeof node.source.value === 'string'
      )
        onSpecifier(node.source);
    },
  };
}

/** A fix that replaces a specifier and keeps its quote character. */
export function rewriteSpecifier(
  context: RuleContext,
  literal: StringLiteral,
  specifier: string,
): (fixer: Fixer) => Fix {
  const quote = context.sourceCode.text.charAt(literal.start);
  return (fixer) =>
    fixer.replaceTextRange(
      [literal.start, literal.end],
      `${quote}${specifier}${quote}`,
    );
}

const manifestDirectories = new Map<string, string | undefined>();

/**
 * The source root of a file: the `src` child of the nearest directory above
 * it that holds a manifest. `undefined` for a file outside it. Cached per
 * directory.
 */
export function sourceRoot(filename: string): string | undefined {
  const workspace = manifestDirectory(dirname(filename));
  if (workspace === undefined) return undefined;
  const root = join(workspace, 'src');
  return isInside(filename, root) ? root : undefined;
}

function manifestDirectory(directory: string): string | undefined {
  if (manifestDirectories.has(directory))
    return manifestDirectories.get(directory);
  const found = existsSync(join(directory, 'package.json'))
    ? directory
    : dirname(directory) === directory
      ? undefined
      : manifestDirectory(dirname(directory));
  manifestDirectories.set(directory, found);
  return found;
}

/** Whether `path` lies strictly inside `directory`. */
export function isInside(path: string, directory: string): boolean {
  const between = relative(directory, path);
  return (
    between !== '' &&
    !between.startsWith('..') &&
    !between.startsWith(sep) &&
    !/^[a-zA-Z]:/.test(between)
  );
}

/** Extensions a module specifier may leave out. */
const MODULE_EXTENSIONS = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
];

/** Whether `path` names a module file: as written, with an extension, or `.js` written for a `.ts` file. */
export function isModuleFile(path: string): boolean {
  if (isFile(path)) return true;
  if (MODULE_EXTENSIONS.some((extension) => isFile(`${path}${extension}`)))
    return true;
  const twin = /\.([cm]?)js(x?)$/.exec(path);
  return (
    twin !== null &&
    isFile(`${path.slice(0, twin.index)}.${twin[1] ?? ''}ts${twin[2] ?? ''}`)
  );
}

/** Whether `path` is a directory with an index module. */
export function isDirectoryIndex(path: string): boolean {
  return MODULE_EXTENSIONS.some((extension) =>
    isFile(join(path, `index${extension}`)),
  );
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Whether `filename` matches one of `globs`, taken relative to `cwd`. */
export function matchesAny(
  filename: string,
  globs: readonly string[],
  cwd: string,
): boolean {
  const path = posix(relative(cwd, filename));
  return globs.some((glob) => globToRegExp(glob).test(path));
}

/** Forward slashes, whatever the platform. */
export function posix(path: string): string {
  return path.split(sep).join('/');
}

/** A glob (`**`, `*`, `?`) as an anchored regular expression over a forward-slash path. */
function globToRegExp(glob: string): RegExp {
  let pattern = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob.charAt(index);
    if (char === '*' && glob.charAt(index + 1) === '*') {
      const slash = glob.charAt(index + 2) === '/';
      pattern += slash ? '(?:.*/)?' : '.*';
      index += slash ? 2 : 1;
    } else if (char === '*') pattern += '[^/]*';
    else if (char === '?') pattern += '[^/]';
    else pattern += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${pattern}$`);
}

/** The 1-based line of a character offset. */
export function lineOf(text: string, offset: number): number {
  let line = 1;
  for (let index = text.indexOf('\n'); index !== -1 && index < offset;) {
    line += 1;
    index = text.indexOf('\n', index + 1);
  }
  return line;
}

/** The name an identifier or string-literal key spells, e.g. an `ImportSpecifier`'s `imported`. */
export function keyName(
  node: IdentifierName | StringLiteral | Node,
): string | undefined {
  if (node.type === 'Identifier') return node.name;
  if (node.type === 'Literal' && typeof node.value === 'string')
    return node.value;
  return undefined;
}

type WalkVisit = (
  node: Node,
  parent: Node | undefined,
  key: string,
) => boolean | void;
