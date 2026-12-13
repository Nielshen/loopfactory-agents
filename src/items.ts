/**
 * Cutting a file into top-level items (spec 4.2) and the "only moved"
 * comparison of two versions of a file (spec 4.3). Shared by the step-down
 * fixer and the move-only verifier.
 */
import { parseSync } from 'oxc-parser';
import type { Comment, Directive, Statement } from 'oxc-parser';
import {
  declaredFunction,
  declaredType,
  unwrapExport,
} from './lint-rules/ast.ts';

/**
 * Compares two versions of a file: fixed items in the same order with the
 * same text, movable items (types and function declarations) as the same
 * multiset. Returns the problems and the items of `after` that moved.
 */
export function compareMoved(
  filename: string,
  before: string,
  after: string,
): Comparison {
  let old: Item[];
  let next: Item[];
  try {
    old = cutItems(filename, before);
    next = cutItems(filename, after);
  } catch (error) {
    return {
      problems: [error instanceof Error ? error.message : String(error)],
      moved: [],
    };
  }
  const problems: string[] = [];
  const oldFixed = old.filter((item) => item.kind === 'fixed');
  const newFixed = next.filter((item) => item.kind === 'fixed');
  for (
    let index = 0;
    index < Math.max(oldFixed.length, newFixed.length);
    index += 1
  )
    if (fixedKey(oldFixed[index]) !== fixedKey(newFixed[index])) {
      problems.push(
        `fixed item ${index + 1} differs: ${firstLine(oldFixed[index] ?? newFixed[index])}`,
      );
      break;
    }
  const surplus = new Map<string, number>();
  for (const item of old)
    if (item.kind !== 'fixed')
      surplus.set(item.text, (surplus.get(item.text) ?? 0) + 1);
  for (const item of next)
    if (item.kind !== 'fixed')
      surplus.set(item.text, (surplus.get(item.text) ?? 0) - 1);
  for (const [text, count] of surplus) {
    if (count > 0) problems.push(`changed or removed: ${firstLine({ text })}`);
    if (count < 0) problems.push(`changed or added: ${firstLine({ text })}`);
  }
  problems.push(...duplicateOrderProblems(old, next));
  const moved = problems.length === 0 ? movedItems(old, next) : [];
  if (moved.length > 0 && hasLintDirectiveRange(filename, before))
    problems.push(
      'the file has an oxlint/eslint disable or enable range: moves across it change what is linted, so they are not verified',
    );
  return { problems, moved: problems.length === 0 ? moved : [] };
}

/** Fixed items compare by text and by role: a directive that becomes a plain expression is a change. */
function fixedKey(item: Item | undefined): string | undefined {
  if (item === undefined) return undefined;
  return item.directive === true ? `directive:${item.text}` : item.text;
}

/**
 * Movable items that share a name keep their order: in a script file the
 * last of two function declarations of one name wins.
 */
function duplicateOrderProblems(
  old: readonly Item[],
  next: readonly Item[],
): string[] {
  const order = (items: readonly Item[], name: string): string[] =>
    items
      .filter((item) => item.kind !== 'fixed' && item.name === name)
      .map((item) => item.text);
  const names = new Set(
    old.flatMap((item) =>
      item.kind !== 'fixed' && item.name !== undefined ? [item.name] : [],
    ),
  );
  return [...names].flatMap((name) => {
    const before = order(old, name);
    return before.length > 1 &&
      JSON.stringify(before) !== JSON.stringify(order(next, name))
      ? [`the declarations of \`${name}\` changed their order`]
      : [];
  });
}

/**
 * Whether a file holds an oxlint or eslint directive that opens or closes a
 * range, other than in the comments before its first statement.
 */
export function hasLintDirectiveRange(filename: string, text: string): boolean {
  const parsed = parseSync(filename, text);
  const first = parsed.program.body[0]?.start ?? text.length;
  return parsed.comments.some(
    (comment) =>
      comment.start > first &&
      /^\s*(?:oxlint|eslint)-(?:disable|enable)(?!-(?:next-)?line)\b/.test(
        comment.value,
      ),
  );
}

/**
 * Cuts `text` into top-level items that together cover every non-whitespace
 * character exactly once. Throws when the file does not parse or the items do
 * not cover it.
 */
export function cutItems(filename: string, text: string): Item[] {
  const parsed = parseSync(filename, text);
  const firstError = parsed.errors[0];
  if (firstError !== undefined)
    throw new Error(`${filename} does not parse: ${firstError.message}`);
  const comments = [...parsed.comments].toSorted((a, b) => a.start - b.start);
  const owned = new Set<Comment>();
  const pieces: Piece[] = [];
  const hashbang = parsed.program.hashbang;
  if (hashbang !== null)
    pieces.push({
      kind: 'fixed',
      start: hashbang.start,
      end: hashbang.end,
      statementStart: hashbang.start,
    });
  for (const statement of parsed.program.body) {
    let end = statement.end;
    for (const comment of comments) {
      if (comment.start < end) continue;
      if (!/^[ \t]*$/.test(text.slice(end, comment.start))) break;
      owned.add(comment);
      end = comment.end;
    }
    pieces.push({
      ...classify(statement),
      start: statement.start,
      end,
      statementStart: statement.start,
    });
  }
  const firstStatement = parsed.program.body[0]?.start;
  for (const piece of pieces) {
    // A comment run before the first statement (licence header, pragmas for the
    // JSX runtime or the type checker) is a fixed item of its own.
    if (
      piece.statementStart === hashbang?.start ||
      piece.statementStart === firstStatement
    )
      continue;
    for (let index = comments.length - 1; index >= 0; index -= 1) {
      const comment = comments[index];
      if (
        comment === undefined ||
        comment.end > piece.start ||
        owned.has(comment)
      )
        continue;
      if (!/^[ \t]*\n[ \t]*$/.test(text.slice(comment.end, piece.start))) break;
      if (
        !/^[ \t]*$/.test(
          text.slice(
            text.lastIndexOf('\n', comment.start - 1) + 1,
            comment.start,
          ),
        )
      )
        break;
      owned.add(comment);
      piece.start = comment.start;
    }
  }
  const loose = comments.filter(
    (comment) =>
      !owned.has(comment) &&
      !pieces.some(
        (piece) => comment.start >= piece.start && comment.end <= piece.end,
      ),
  );
  for (const run of commentRuns(text, loose))
    pieces.push({
      kind: 'fixed',
      start: run.start,
      end: run.end,
      statementStart: run.start,
    });
  const sorted = mergeOverloads(pieces.toSorted((a, b) => a.start - b.start));
  assertCoverage(filename, text, sorted);
  return sorted.map((piece) => ({
    ...piece,
    text: text.slice(piece.start, piece.end),
  }));
}

function classify(
  statement: Directive | Statement,
): Pick<Piece, 'kind' | 'name' | 'overload' | 'directive'> {
  if (
    statement.type === 'ExpressionStatement' &&
    'directive' in statement &&
    typeof statement.directive === 'string'
  )
    return { kind: 'fixed', directive: true };
  const type = declaredType(statement);
  if (type !== undefined) return { kind: 'type', name: type.id.name };
  const fn = declaredFunction(statement);
  if (fn?.id) return { kind: 'function', name: fn.id.name };
  const node = unwrapExport(statement);
  if (node.type === 'FunctionDeclaration' && node.body !== null)
    return { kind: 'function' };
  if (node.type === 'TSDeclareFunction' && node.id !== null)
    return { kind: 'fixed', overload: node.id.name };
  return { kind: 'fixed' };
}

/** Consecutive overload signatures of one name and the implementation after them: one fixed item. */
function mergeOverloads(pieces: readonly Piece[]): Piece[] {
  const merged: Piece[] = [];
  for (const piece of pieces) {
    const previous = merged.at(-1);
    if (
      previous?.overload !== undefined &&
      (piece.overload === previous.overload || piece.name === previous.overload)
    ) {
      previous.end = piece.end;
      if (piece.overload === undefined) delete previous.overload;
      continue;
    }
    merged.push({ ...piece });
  }
  return merged.map((piece) => {
    const { overload: _overload, ...rest } = piece;
    return rest;
  });
}

/** Runs of comments with no empty line between them. */
function commentRuns(
  text: string,
  comments: readonly Comment[],
): { start: number; end: number }[] {
  const runs: { start: number; end: number }[] = [];
  for (const comment of comments) {
    const last = runs.at(-1);
    if (
      last !== undefined &&
      /^[ \t]*\n?[ \t]*$/.test(text.slice(last.end, comment.start))
    )
      last.end = comment.end;
    else runs.push({ start: comment.start, end: comment.end });
  }
  return runs;
}

function assertCoverage(
  filename: string,
  text: string,
  pieces: readonly Piece[],
): void {
  let position = 0;
  for (const piece of pieces) {
    if (piece.start < position)
      throw new Error(`${filename}: items overlap at offset ${piece.start}`);
    if (text.slice(position, piece.start).trim() !== '')
      throw new Error(
        `${filename}: text at offset ${position} belongs to no item`,
      );
    position = piece.end;
  }
  if (text.slice(position).trim() !== '')
    throw new Error(
      `${filename}: text at offset ${position} belongs to no item`,
    );
}

/**
 * The items of `next` outside a heaviest common subsequence, where keeping a
 * fixed item weighs more than any number of functions, and a function more
 * than any number of types. These are the declarations that went down.
 */
function movedItems(old: readonly Item[], next: readonly Item[]): Item[] {
  const types = old.filter((item) => item.kind === 'type').length;
  const functions = old.filter((item) => item.kind === 'function').length;
  const weight = (item: Item): number =>
    item.kind === 'type'
      ? 1
      : item.kind === 'function'
        ? types + 1
        : (functions + 1) * (types + 1);
  const rows = old.length + 1;
  const cols = next.length + 1;
  const table = new Float64Array(rows * cols);
  for (let i = old.length - 1; i >= 0; i -= 1)
    for (let j = next.length - 1; j >= 0; j -= 1) {
      const a = old[i];
      const b = next[j];
      const skip = Math.max(
        table[(i + 1) * cols + j] ?? 0,
        table[i * cols + j + 1] ?? 0,
      );
      const keep =
        a !== undefined &&
        b !== undefined &&
        a.text === b.text &&
        a.kind === b.kind
          ? weight(a) + (table[(i + 1) * cols + j + 1] ?? 0)
          : 0;
      table[i * cols + j] = Math.max(skip, keep);
    }
  const kept = new Set<number>();
  for (let i = 0, j = 0; i < old.length && j < next.length;) {
    const a = old[i];
    const b = next[j];
    const here = table[i * cols + j] ?? 0;
    if (
      a !== undefined &&
      b !== undefined &&
      a.text === b.text &&
      a.kind === b.kind &&
      here === weight(a) + (table[(i + 1) * cols + j + 1] ?? 0)
    ) {
      kept.add(j);
      i += 1;
      j += 1;
    } else if (here === (table[(i + 1) * cols + j] ?? 0)) i += 1;
    else j += 1;
  }
  return next.filter((_item, index) => !kept.has(index));
}

/** The first line of an item's text, for messages. */
export function firstLine(item: { readonly text: string } | undefined): string {
  return (item?.text ?? '(missing)').split('\n')[0] ?? '';
}

interface Piece {
  kind: ItemKind;
  /** A directive prologue entry such as `'use client'`. */
  directive?: boolean;
  name?: string;
  /** The name of the overload signature this piece is, while merging. */
  overload?: string;
  start: number;
  end: number;
  /** Where the statement itself starts, after its leading comments. */
  statementStart: number;
}

interface Comparison {
  readonly problems: readonly string[];
  readonly moved: readonly Item[];
}

/** One top-level item: a statement with its comments, or a run of loose comments. */
export interface Item {
  readonly kind: ItemKind;
  readonly directive?: boolean;
  readonly name?: string;
  readonly start: number;
  readonly end: number;
  readonly statementStart: number;
  readonly text: string;
}

type ItemKind = 'type' | 'function' | 'fixed';
