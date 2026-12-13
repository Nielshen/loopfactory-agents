/**
 * The mutants of a TypeScript source file for `loopfactory mutate`. Each
 * mutant is one small change at a position taken from the syntax tree, so
 * nothing in a type, an import or export list, a comment or a string is
 * touched:
 *
 * - `equality`: `===` and `!==` swap
 * - `relational`: `<` and `<=` swap, `>` and `>=` swap
 * - `arithmetic`: `+` and `-` swap, `*` and `/` swap
 * - `logical`: `&&` and `||` swap, `??` becomes `||`
 * - `negation`: a prefix `!` is removed
 * - `boolean`: `true` and `false` swap
 *
 * Ids are `<kind>@<line>:<column>` (1-based), stable for an unchanged file.
 */
import { parseSync } from 'oxc-parser';
import { isRecord } from '../check/shared.ts';

const OPERATORS: Readonly<Record<string, OperatorMutation>> = {
  '===': { kind: 'equality', replacement: '!==' },
  '!==': { kind: 'equality', replacement: '===' },
  '<': { kind: 'relational', replacement: '<=' },
  '<=': { kind: 'relational', replacement: '<' },
  '>': { kind: 'relational', replacement: '>=' },
  '>=': { kind: 'relational', replacement: '>' },
  '+': { kind: 'arithmetic', replacement: '-' },
  '-': { kind: 'arithmetic', replacement: '+' },
  '*': { kind: 'arithmetic', replacement: '/' },
  '/': { kind: 'arithmetic', replacement: '*' },
  '&&': { kind: 'logical', replacement: '||' },
  '||': { kind: 'logical', replacement: '&&' },
  '??': { kind: 'logical', replacement: '||' },
};
/** Keys whose subtree is a type, never runtime code. */
const TYPE_KEYS = new Set([
  'typeAnnotation',
  'returnType',
  'typeParameters',
  'typeArguments',
  'superTypeArguments',
  'implements',
]);
/** Nodes without runtime code worth mutating. */
const SKIPPED = new Set([
  'ImportDeclaration',
  'ExportAllDeclaration',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSDeclareFunction',
  'TSImportEqualsDeclaration',
]);

/** Every mutant of a source file, in the order of their position; throws when it does not parse. */
export function mutantsOf(fileName: string, text: string): Mutant[] {
  const parsed = parseSync(fileName, text);
  const [error] = parsed.errors;
  if (error !== undefined)
    throw new Error(`${fileName} does not parse: ${error.message}`);
  const starts = lineStarts(text);
  const mutants: Mutant[] = [];
  const add = (
    start: number,
    end: number,
    kind: MutantKind,
    replacement: string,
  ): void => {
    const line = lineOf(starts, start);
    const column = start - (starts[line] ?? 0) + 1;
    mutants.push({
      id: `${kind}@${String(line + 1)}:${String(column)}`,
      start,
      end,
      line: line + 1,
      column,
      original: text.slice(start, end),
      replacement,
      kind,
    });
  };
  visit(parsed.program, text, add);
  return mutants.toSorted((a, b) => a.start - b.start);
}

/** The text with exactly `[start, end)` replaced by the mutant's replacement. */
export function applyMutant(text: string, mutant: Mutant): string {
  if (text.slice(mutant.start, mutant.end) !== mutant.original)
    throw new Error(
      `mutant ${mutant.id} does not match the text at ${String(mutant.start)}`,
    );
  return (
    text.slice(0, mutant.start) + mutant.replacement + text.slice(mutant.end)
  );
}

function visit(node: unknown, text: string, add: Add): void {
  if (Array.isArray(node)) {
    for (const child of node) visit(child, text, add);
    return;
  }
  if (!isRecord(node) || typeof node.type !== 'string') return;
  if (SKIPPED.has(node.type) || node.declare === true) return;
  if (node.type === 'ExportNamedDeclaration' && node.declaration === null)
    return;
  mutateNode(node, text, add);
  for (const [key, child] of Object.entries(node))
    if (!TYPE_KEYS.has(key) && typeof child === 'object' && child !== null)
      visit(child, text, add);
}

function mutateNode(
  node: Record<string, unknown>,
  text: string,
  add: Add,
): void {
  const { type, operator, start } = node;
  if (typeof start !== 'number') return;
  if (
    (type === 'BinaryExpression' || type === 'LogicalExpression') &&
    typeof operator === 'string'
  ) {
    const mutation = OPERATORS[operator];
    const left = isRecord(node.left) ? node.left.end : undefined;
    if (mutation === undefined || typeof left !== 'number') return;
    const at = operatorStart(text, left, operator);
    if (at !== undefined)
      add(at, at + operator.length, mutation.kind, mutation.replacement);
  } else if (
    type === 'UnaryExpression' &&
    operator === '!' &&
    text[start] === '!'
  )
    add(start, start + 1, 'negation', '');
  else if (type === 'Literal' && typeof node.value === 'boolean') {
    const end = node.end;
    if (typeof end === 'number')
      add(start, end, 'boolean', node.value ? 'false' : 'true');
  }
}

/** Where the operator starts after the left operand: past spaces, comments and closing parentheses. */
function operatorStart(
  text: string,
  from: number,
  operator: string,
): number | undefined {
  let index = from;
  while (index < text.length) {
    const char = text[index] ?? '';
    if (/\s/.test(char) || char === ')') index += 1;
    else if (text.startsWith('/*', index)) {
      const close = text.indexOf('*/', index + 2);
      if (close === -1) return undefined;
      index = close + 2;
    } else if (text.startsWith('//', index)) {
      const close = text.indexOf('\n', index);
      if (close === -1) return undefined;
      index = close + 1;
    } else break;
  }
  return text.startsWith(operator, index) ? index : undefined;
}

function lineStarts(text: string): number[] {
  const starts = [0];
  for (let index = 0; index < text.length; index += 1)
    if (text[index] === '\n') starts.push(index + 1);
  return starts;
}

/** The 0-based line of an offset, by binary search over the line starts. */
function lineOf(starts: readonly number[], offset: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= offset) low = middle;
    else high = middle - 1;
  }
  return low;
}

type Add = (
  start: number,
  end: number,
  kind: MutantKind,
  replacement: string,
) => void;

interface OperatorMutation {
  readonly kind: MutantKind;
  readonly replacement: string;
}

export interface Mutant {
  readonly id: string;
  /** Offset of the first replaced character. */
  readonly start: number;
  /** Offset after the last replaced character. */
  readonly end: number;
  /** 1-based line of `start`. */
  readonly line: number;
  /** 1-based column of `start`. */
  readonly column: number;
  readonly original: string;
  readonly replacement: string;
  readonly kind: MutantKind;
}

export type MutantKind =
  | 'equality'
  | 'relational'
  | 'arithmetic'
  | 'logical'
  | 'negation'
  | 'boolean';
