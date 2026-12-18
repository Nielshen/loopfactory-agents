/**
 * The `file-size` rule (docs/guides/rust.md, "File size"): a source file of a
 * language whose linter has no line cap holds at most the lines `fileSize`
 * of `harness.config.ts` gives its language, 600 for Rust by default.
 * TypeScript has its cap in Oxlint (`max-lines` 800, `config/oxlint.ts`).
 *
 * Every line counts, blank and comment lines too, as `max-lines` counts
 * them, except the lines of an inline `#[cfg(test)] mod name { … }` block.
 * Exempt are tests (a file below a `tests/` directory, `*_test.rs`,
 * `*_tests.rs`, `test.rs`, `tests.rs`), test data (below `fixtures/` or `testdata/`) and generated
 * code (below `generated/` or `gen/`, or `@generated` or `DO NOT EDIT` in
 * its first five lines, the markers of rustfmt and wit-bindgen).
 *
 * At `check.lint: 'warn'` the findings are printed as warnings; an agent's
 * run is always `error` (`effectiveLint`).
 */
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { LintLevel } from '../harness-config.ts';
import { effectiveLint } from '../toolchains/toolchain.ts';
import { repoFiles } from './shared.ts';
import type { Finding, RuleResult } from './shared.ts';

const RULE = 'file-size';

/** The languages the rule knows: their file extension and their name in a finding. */
const FILE_SIZE_LANGUAGES = {
  rust: { extension: '.rs', name: 'Rust' },
} as const;

export const DEFAULT_FILE_SIZE: FileSizeLimits = { rust: 600 };

/** Directories whose files are tests, test data or generated code. */
const EXEMPT_DIRS = new Set([
  'tests',
  'fixtures',
  'testdata',
  'generated',
  'gen',
]);
const TEST_FILE = /(?:^|_)tests?\.rs$/;
const GENERATED_MARKER = /@generated|DO NOT EDIT/;
const MARKER_LINES = 5;

export async function checkFileSize(
  root: string,
  limits: FileSizeLimits,
  lint: LintLevel,
  env: Readonly<Record<string, string | undefined>>,
  files?: readonly string[],
): Promise<RuleResult> {
  const listed = files ?? (await repoFiles(root));
  const sized = await Promise.all(
    listed.map(async (file) => fileFinding(root, file, limits)),
  );
  const findings = sized.filter((finding) => finding !== undefined);
  if (effectiveLint(lint, env) === 'error')
    return { rule: RULE, findings, notices: [] };
  return {
    rule: RULE,
    findings: [],
    notices: findings.map(
      (finding) => `warning: ${finding.file ?? ''}: ${finding.message}`,
    ),
  };
}

/** The finding for one repo file, or undefined when it is in no language, exempt or short enough. */
async function fileFinding(
  root: string,
  file: string,
  limits: FileSizeLimits,
): Promise<Finding | undefined> {
  const language = languageOf(file);
  if (language === undefined || exemptPath(file)) return undefined;
  const path = join(root, file);
  if (!(await lstat(path)).isFile()) return undefined;
  const text = await readFile(path, 'utf8');
  if (generated(text)) return undefined;
  const limit = limits[language];
  const total = lineCount(text);
  if (total <= limit) return undefined;
  const testLines = cfgTestLines(text);
  const counted = total - testLines;
  if (counted <= limit) return undefined;
  const where = testLines === 0 ? '' : ' outside #[cfg(test)] modules';
  return {
    file,
    message: `${counted} lines${where}, above the limit of ${limit} for a ${FILE_SIZE_LANGUAGES[language].name} file; split it into modules (fileSize.${language} in harness.config.ts)`,
  };
}

function languageOf(file: string): FileSizeLanguage | undefined {
  for (const [language, { extension }] of Object.entries(FILE_SIZE_LANGUAGES))
    if (file.endsWith(extension) && isLanguage(language)) return language;
  return undefined;
}

export function isLanguage(name: string): name is FileSizeLanguage {
  return Object.hasOwn(FILE_SIZE_LANGUAGES, name);
}

/** A test file, test data or a generated tree, by its path alone. */
export function exemptPath(file: string): boolean {
  const segments = file.split('/');
  const name = segments.pop() ?? '';
  return TEST_FILE.test(name) || segments.some((dir) => EXEMPT_DIRS.has(dir));
}

function generated(text: string): boolean {
  return GENERATED_MARKER.test(text.split('\n', MARKER_LINES).join('\n'));
}

/** Lines as an editor numbers them: a final newline starts no line of its own. */
export function lineCount(text: string): number {
  if (text === '') return 0;
  const lines = text.split('\n').length;
  return text.endsWith('\n') ? lines - 1 : lines;
}

const CFG_TEST = /#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/g;
const MODULE_HEAD =
  /\s*(?:pub(?:\s*\([^)]*\))?\s+)?mod\s+(?:r#)?[A-Za-z_]\w*\s*\{/y;

/**
 * The lines of the inline `#[cfg(test)]` modules of a Rust file, from the
 * attribute to the closing brace; comments and literals cannot fool it,
 * since it reads a masked copy (`maskRust`). A `#[cfg(test)] mod tests;`
 * has no lines here: its file is `tests.rs`, which is exempt by name.
 */
export function cfgTestLines(text: string): number {
  const code = maskRust(text);
  let lines = 0;
  CFG_TEST.lastIndex = 0;
  for (
    let match = CFG_TEST.exec(code);
    match !== null;
    match = CFG_TEST.exec(code)
  ) {
    const open = moduleBrace(code, CFG_TEST.lastIndex);
    if (open === undefined) continue;
    const close = closingBrace(code, open);
    lines += lineOf(code, close) - lineOf(code, match.index) + 1;
    CFG_TEST.lastIndex = close + 1;
  }
  return lines;
}

/** The `{` of a module that follows an attribute ending at `from`, past further attributes. */
function moduleBrace(code: string, from: number): number | undefined {
  let at = from;
  for (;;) {
    while (/\s/.test(code[at] ?? '')) at += 1;
    if (code[at] !== '#' || code[at + 1] !== '[') break;
    at = closingOf(code, at + 1, '[', ']') + 1;
  }
  MODULE_HEAD.lastIndex = at;
  return MODULE_HEAD.exec(code) === null
    ? undefined
    : MODULE_HEAD.lastIndex - 1;
}

function closingBrace(code: string, open: number): number {
  return closingOf(code, open, '{', '}');
}

/** The index of the bracket that closes the one at `open`; the end of the text when none does. */
function closingOf(
  code: string,
  open: number,
  opening: string,
  closing: string,
): number {
  let depth = 0;
  for (let at = open; at < code.length; at += 1) {
    if (code[at] === opening) depth += 1;
    else if (code[at] === closing) {
      depth -= 1;
      if (depth === 0) return at;
    }
  }
  return code.length - 1;
}

function lineOf(code: string, index: number): number {
  let line = 1;
  for (let at = 0; at < index; at += 1) if (code[at] === '\n') line += 1;
  return line;
}

const RAW_STRING = /[bc]?r(#*)"/y;

/**
 * The Rust source with comments and the contents of string and character
 * literals turned into spaces, newlines kept, so that a brace or an
 * attribute in them is not read as code. Lifetimes stay as they are.
 */
export function maskRust(text: string): string {
  const out = text.split('');
  let at = 0;
  while (at < text.length) {
    const end = literalEnd(text, at);
    if (end === undefined) at += 1;
    else {
      for (; at < end; at += 1) if (out[at] !== '\n') out[at] = ' ';
    }
  }
  return out.join('');
}

/** The end of the comment or literal that starts at `at`, or undefined when none does. */
function literalEnd(text: string, at: number): number | undefined {
  const char = text[at];
  const next = text[at + 1];
  if (char === '/' && next === '/') {
    const newline = text.indexOf('\n', at);
    return newline === -1 ? text.length : newline;
  }
  if (char === '/' && next === '*') return blockCommentEnd(text, at);
  if (char === '"') return stringEnd(text, at + 1);
  if (char === "'") return charEnd(text, at);
  if (
    (char === 'r' || char === 'b' || char === 'c') &&
    (next === '"' || next === '#' || next === 'r') &&
    !/\w/.test(text[at - 1] ?? '')
  )
    return rawStringEnd(text, at);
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

export type FileSizeLimits = Readonly<Record<FileSizeLanguage, number>>;

type FileSizeLanguage = keyof typeof FILE_SIZE_LANGUAGES;
