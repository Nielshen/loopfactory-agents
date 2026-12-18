/**
 * Reading Rust source without a parser, for the boundary rules
 * (`crate-layers`, `host-seam`, `manifest-names`): where the comments and
 * literals are, which items only tests build, and which files are tests.
 * Every view keeps the text's length and its newlines, so an index into
 * one is an index into the others.
 */

import { readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';

/** The comment-free and the literal-free views of a Rust file. */
export function rustViews(text: string): RustViews {
  const code = text.split('');
  const masked = text.split('');
  for (const span of rustSpans(text))
    for (let at = span.start; at < span.end; at += 1)
      if (text[at] !== '\n') {
        masked[at] = ' ';
        if (span.kind === 'comment') code[at] = ' ';
      }
  return { code: code.join(''), masked: masked.join('') };
}

/** `text` with the characters of `ranges` blanked, newlines kept. */
export function blank(
  text: string,
  ranges: readonly (readonly [number, number])[],
): string {
  const out = text.split('');
  for (const [start, end] of ranges)
    for (let at = start; at < end; at += 1) if (out[at] !== '\n') out[at] = ' ';
  return out.join('');
}

const CFG_TEST = /#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/g;
/** A file whose inner attributes, at its start, include `#![cfg(test)]`: all of it is test code. */
const FILE_CFG_TEST =
  /^\s*(?:#\s*!\s*\[[^\]]*\]\s*)*#\s*!\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/u;

/**
 * The ranges of the items under a `#[cfg(test)]` attribute, read from the
 * masked view: from the attribute to the item's `;` or closing brace,
 * whichever comes first at its own depth. A `#[cfg(test)] mod tests;`
 * covers only that line; its file is a test file by name. A file that
 * starts with `#![cfg(test)]` is one range.
 */
export function cfgTestRanges(masked: string): [number, number][] {
  if (FILE_CFG_TEST.test(masked)) return [[0, masked.length]];
  const ranges: [number, number][] = [];
  CFG_TEST.lastIndex = 0;
  for (
    let match = CFG_TEST.exec(masked);
    match !== null;
    match = CFG_TEST.exec(masked)
  ) {
    const end = itemEnd(masked, CFG_TEST.lastIndex);
    ranges.push([match.index, end]);
    CFG_TEST.lastIndex = end;
  }
  return ranges;
}

/** Where the item that starts at `from` ends: past its `;` at depth 0 or its outermost closing brace. */
function itemEnd(masked: string, from: number): number {
  let depth = 0;
  for (let at = from; at < masked.length; at += 1) {
    const char = masked[at];
    if (char === '{' || char === '(' || char === '[') depth += 1;
    else if (char === '}' || char === ')' || char === ']') {
      depth -= 1;
      if (depth === 0 && char === '}') return at + 1;
      if (depth < 0) return at;
    } else if (char === ';' && depth === 0) return at + 1;
  }
  return masked.length;
}

/** The index of the bracket that closes the one at `open`; the text's length when none does. */
export function closingBracket(masked: string, open: number): number {
  const opening = masked[open];
  const closing = { '{': '}', '(': ')', '[': ']' }[opening ?? ''];
  if (closing === undefined) return masked.length;
  let depth = 0;
  for (let at = open; at < masked.length; at += 1) {
    if (masked[at] === opening) depth += 1;
    else if (masked[at] === closing) {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return masked.length;
}

/** The 1-based line of an index. */
export function lineAt(text: string, index: number): number {
  let line = 1;
  for (let at = 0; at < index && at < text.length; at += 1)
    if (text[at] === '\n') line += 1;
  return line;
}

/** The comments and the string and character literals of a Rust file, in order. */
function rustSpans(text: string): Span[] {
  const spans: Span[] = [];
  let at = 0;
  while (at < text.length) {
    const span = spanAt(text, at);
    if (span === undefined) at += 1;
    else {
      spans.push(span);
      at = Math.max(span.end, at + 1);
    }
  }
  return spans;
}

const RAW_STRING = /[bc]?r(#*)"/y;

function spanAt(text: string, at: number): Span | undefined {
  const char = text[at];
  const next = text[at + 1];
  if (char === '/' && next === '/') {
    const newline = text.indexOf('\n', at);
    return {
      start: at,
      end: newline === -1 ? text.length : newline,
      kind: 'comment',
    };
  }
  if (char === '/' && next === '*')
    return { start: at, end: blockCommentEnd(text, at), kind: 'comment' };
  if (char === '"')
    return { start: at, end: stringEnd(text, at + 1), kind: 'literal' };
  if (char === "'") {
    const end = charEnd(text, at);
    return end === undefined ? undefined : { start: at, end, kind: 'literal' };
  }
  if (
    (char === 'r' || char === 'b' || char === 'c') &&
    !/\w/.test(text[at - 1] ?? '')
  ) {
    const end = rawStringEnd(text, at);
    return end === undefined ? undefined : { start: at, end, kind: 'literal' };
  }
  return undefined;
}

function blockCommentEnd(text: string, start: number): number {
  let depth = 0;
  for (let at = start; at < text.length - 1; at += 1) {
    const pair = text.slice(at, at + 2);
    if (pair === '/*') {
      depth += 1;
      at += 1;
    } else if (pair === '*/') {
      depth -= 1;
      at += 1;
      if (depth === 0) return at + 1;
    }
  }
  return text.length;
}

/** The end of a string whose contents start at `from`, past its closing quote. */
function stringEnd(text: string, from: number): number {
  for (let at = from; at < text.length; at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === '"') return at + 1;
  }
  return text.length;
}

/** A character literal's end, or undefined for a lifetime or a label. */
function charEnd(text: string, start: number): number | undefined {
  if (text[start + 1] === '\\') {
    const close = text.indexOf("'", start + 3);
    return close === -1 ? text.length : close + 1;
  }
  const width = (text.codePointAt(start + 1) ?? 0) > 0xff_ff ? 2 : 1;
  const close = start + 1 + width;
  return text[close] === "'" ? close + 1 : undefined;
}

function rawStringEnd(text: string, start: number): number | undefined {
  RAW_STRING.lastIndex = start;
  const match = RAW_STRING.exec(text);
  if (match === null) return undefined;
  const closing = `"${match[1] ?? ''}`;
  const close = text.indexOf(closing, RAW_STRING.lastIndex);
  return close === -1 ? text.length : close + closing.length;
}

/** The value of a plain or raw string literal, escapes read; undefined for anything else. */
export function stringValue(literal: string): string | undefined {
  const raw = /^r(#*)"([\s\S]*)"\1$/u.exec(literal);
  if (raw !== null) return raw[2];
  if (!/^"[\s\S]*"$/u.test(literal)) return undefined;
  return literal
    .slice(1, -1)
    .replaceAll(
      /\\(u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{2}|\n\s*|.)/gu,
      (_, escape: string) => {
        if (escape.startsWith('u{'))
          return String.fromCodePoint(Number.parseInt(escape.slice(2, -1), 16));
        if (escape.startsWith('x'))
          return String.fromCodePoint(Number.parseInt(escape.slice(1), 16));
        if (escape.startsWith('\n')) return '';
        return { n: '\n', r: '\r', t: '\t', '0': '\0' }[escape] ?? escape;
      },
    );
}

const APP_MANIFEST = 'app.toml';
const CARGO_MANIFEST = 'Cargo.toml';
const WORKSPACE_TABLE = /^\s*\[workspace\]/mu;

/**
 * The wasm apps of a repo (ADR 0014's layout): the directories with
 * `app.toml` beside a `Cargo.toml`, tests and test data aside. A
 * component without `app.toml`, such as a platform's own, is no app.
 */
export function appDirs(files: readonly string[]): string[] {
  const present = new Set(files);
  return files
    .filter(
      (file) =>
        posix.basename(file) === APP_MANIFEST &&
        !testPath(file) &&
        present.has(posix.join(posix.dirname(file), CARGO_MANIFEST)),
    )
    .map((file) => posix.dirname(file));
}

/** Directories whose files are tests or test data. */
const TEST_DIRS = new Set(['tests', 'fixtures', 'testdata']);
const TEST_DATA_DIRS = new Set(['fixtures', 'testdata']);
const TEST_FILE = /(?:^|_)tests?\.rs$/;

/** Test code or test data anywhere, by its repo-relative path alone: what is never an app. */
export function testPath(file: string): boolean {
  const segments = file.split('/');
  const name = segments.pop() ?? '';
  return TEST_FILE.test(name) || segments.some((dir) => TEST_DIRS.has(dir));
}

/**
 * A Rust file that only tests build, by its path: below a `tests/`
 * directory, below `fixtures/` or `testdata/` outside `src/` (a module
 * under `src/` is compiled whatever its directory is called), or named
 * `tests.rs`, `test.rs`, `*_test.rs` or `*_tests.rs`, the usual file of a
 * `#[cfg(test)] mod tests;`. A production module with such a name is not
 * seen: the known gap of reading paths.
 */
export function testSource(file: string): boolean {
  const segments = file.split('/');
  const name = segments.pop() ?? '';
  if (TEST_FILE.test(name) || segments.includes('tests')) return true;
  const source = segments.indexOf('src');
  return segments.some(
    (dir, index) =>
      TEST_DATA_DIRS.has(dir) && (source === -1 || index < source),
  );
}

/** The directories whose `Cargo.toml` has a `[workspace]` table. */
export async function cargoWorkspaces(
  root: string,
  files: readonly string[],
): Promise<Set<string>> {
  const manifests = files.filter(
    (file) => posix.basename(file) === CARGO_MANIFEST,
  );
  const tables = await Promise.all(
    manifests.map(async (file) =>
      WORKSPACE_TABLE.test(await readFile(join(root, file), 'utf8'))
        ? posix.dirname(file)
        : undefined,
    ),
  );
  return new Set(tables.filter((dir) => dir !== undefined));
}

/**
 * The Cargo workspace an app builds in, as Cargo finds it: the nearest
 * directory from the app up to the root with a `[workspace]` table, else
 * the app's own directory.
 */
export function workspaceOf(
  app: string,
  workspaces: ReadonlySet<string>,
): string {
  for (let dir = app; ; dir = posix.dirname(dir)) {
    if (workspaces.has(dir)) return dir;
    if (dir === '.') return app;
  }
}

/** The deepest of `dirs` a file lies in; undefined when none holds it. */
export function deepestDir(
  file: string,
  dirs: Iterable<string>,
): string | undefined {
  let best: string | undefined;
  for (const dir of dirs)
    if (
      isUnder(file, dir) &&
      (best === undefined ||
        best === '.' ||
        (dir !== '.' && dir.length > best.length))
    )
      best = dir;
  return best;
}

/** Whether a repo file lies in a directory (`.` is the root). */
function isUnder(file: string, dir: string): boolean {
  return dir === '.' || file.startsWith(`${dir}/`);
}

export interface RustViews {
  /** The text with its comments blanked: literals stay. */
  readonly code: string;
  /** The text with its comments and the contents of its literals blanked. */
  readonly masked: string;
}

interface Span {
  readonly start: number;
  readonly end: number;
  readonly kind: 'comment' | 'literal';
}
